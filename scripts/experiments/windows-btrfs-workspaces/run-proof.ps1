#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{2,63}$')][string]$RunId,
    [Parameter(Mandatory)][ValidateSet('NtfsCopy','BtrfsSnapshot')][string]$Mode,
    [Parameter(Mandatory)][string]$ArtifactDir,
    [switch]$SkipBuild
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$owner='e27b8dab-739e-436c-a5bf-577383a9ad83'
$vmId='a70fed6f-8f7a-46e1-8bf9-35497570cafc'
$originVmId='e40cf8df-bf6e-4175-b674-6a46e9bdc309'
$root='C:\PaseoNamespaceLab'
$ownerLeaf='.paseo-windows-btrfs-owner.json'
$node='C:\PaseoSnapshotLab\tools\node-v24.22.2-win-x64\node.exe'
$compiler='C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$utf8=[Text.UTF8Encoding]::new($false)
$ownedProcesses=[Collections.Generic.List[object]]::new()
$report=$null
$reportPath=$null

function Assert-PlainPath([string]$Value) {
    if($Value -notmatch '^[A-Za-z]:\\' -or $Value.Substring(2).Contains(':')){throw 'An absolute local path without alternate streams is required'}
    $full=[IO.Path]::GetFullPath($Value)
    $current=$full
    while($current){
        if(Test-Path -LiteralPath $current){
            if((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw ('Linked operation path refused: '+$current)}
        }
        $parent=[IO.Path]::GetDirectoryName($current)
        if(-not $parent -or $parent -eq $current){break}
        $current=$parent
    }
    return $full
}
function Assert-Below([string]$Value,[string]$Parent) {
    $full=Assert-PlainPath $Value
    if(-not $full.StartsWith($Parent.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw ('Path escaped its owned root: '+$full)}
    return $full
}
function Hash-File([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Write-NewJson([string]$Path,$Value) {
    $null=Assert-PlainPath $Path
    $bytes=$utf8.GetBytes(($Value|ConvertTo-Json -Depth 35))
    $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Save-Report {
    if(-not $reportPath){return}
    $temporary=$reportPath+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    Write-NewJson $temporary $report
    [IO.File]::Move($temporary,$reportPath,$true)
}
function Write-Owner([string]$Directory) {
    Write-NewJson ($Directory+'\'+$ownerLeaf) ([ordered]@{schema=1;kind='paseo-windows-btrfs-experiment-root';owner=$owner})
}
function Assert-Guest {
    if($PSVersionTable.PSEdition -ne 'Core' -or $PSVersionTable.PSVersion.Major -lt 7 -or -not [Environment]::Is64BitProcess -or $env:OS -cne 'Windows_NT'){throw 'Run only in x64 PowerShell 7 inside the namespace lab guest'}
    $null=Assert-PlainPath ($root+'\owner.json')
    $current=Get-Content -LiteralPath ($root+'\owner.json') -Raw|ConvertFrom-Json
    $legacy=Get-Content -LiteralPath 'C:\PaseoSnapshotLab\guest.json' -Raw|ConvertFrom-Json
    $machine=Get-CimInstance Win32_ComputerSystem
    $product=Get-CimInstance Win32_ComputerSystemProduct
    if($machine.Manufacturer.Trim() -cne 'Microsoft Corporation' -or $machine.Model.Trim() -cne 'Virtual Machine' -or $env:COMPUTERNAME -cne 'PASEO-SNAPLAB'){throw 'Exact Hyper-V guest hardware and hostname are required'}
    if($current.schema -ne 1 -or $current.kind -cne 'paseo-windows-namespace-guest' -or $current.owner -cne $owner -or $current.vmId -ine $vmId -or $current.originVmId -ine $originVmId -or $current.hostDriversAllowed -ne $false -or $current.hostFolderSharesAllowed -ne $false -or $current.physicalDisksAllowed -ne $false){throw 'New namespace guest ownership record differs'}
    if($legacy.schema -ne 1 -or $legacy.vmId -ine $originVmId -or $legacy.purpose -cne 'Disposable Payload SQLite filesystem snapshot lab' -or $legacy.hostDriversAllowed -ne $false -or $legacy.hostFolderSharesAllowed -ne $false -or $legacy.physicalDisksAllowed -ne $false){throw 'Original disposable guest lineage differs'}
    if($current.PSObject.Properties.Name -contains 'hardwareUuid'){
        if($current.hardwareUuid -ine $product.UUID){throw 'Guest hardware UUID differs from the owner record'}
    }
    return [ordered]@{owner=$owner;vmId=$vmId;originVmId=$originVmId;hardwareUuid=$product.UUID;manufacturer=$machine.Manufacturer;model=$machine.Model;computerName=$env:COMPUTERNAME;ownerRecordSha256=(Hash-File ($root+'\owner.json'));legacyRecordSha256=(Hash-File 'C:\PaseoSnapshotLab\guest.json')}
}
function New-CapturedProcess([string]$File,[string[]]$Arguments,[string]$Label,[string]$NamespaceReport='') {
    $outPath=$runRoot+'\'+$Label+'.stdout.log'
    $errPath=$runRoot+'\'+$Label+'.stderr.log'
    $si=[Diagnostics.ProcessStartInfo]::new()
    $si.FileName=$File;$si.UseShellExecute=$false;$si.CreateNoWindow=$true
    $si.WorkingDirectory=$ArtifactDir
    $si.RedirectStandardOutput=$true;$si.RedirectStandardError=$true
    foreach($argument in $Arguments){$si.ArgumentList.Add($argument)}
    $si.Environment['PASEO_WINDOWS_SNAPSHOT_EXPERIMENT']='1'
    $process=[Diagnostics.Process]::new();$process.StartInfo=$si
    $stdout=[IO.File]::Open($outPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    $stderr=[IO.File]::Open($errPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    $item=[pscustomobject]@{label=$Label;process=$process;stdout=$stdout;stderr=$stderr;stdoutTask=$null;stderrTask=$null;stdoutPath=$outPath;stderrPath=$errPath;namespaceReport=$NamespaceReport;pid=$null;forcedRootStop=$false;streamsClosed=$false;finished=$false}
    $ownedProcesses.Add($item)
    if(-not $process.Start()){throw ('Cannot start '+$Label)}
    $item.pid=$process.Id
    $item.stdoutTask=$process.StandardOutput.BaseStream.CopyToAsync($stdout)
    $item.stderrTask=$process.StandardError.BaseStream.CopyToAsync($stderr)
    return $item
}
function Complete-CapturedProcess($Item,[int[]]$AllowedCodes=@(0)) {
    if(-not $Item.process.HasExited){throw ('Process is still running: '+$Item.label)}
    $tasks=[Threading.Tasks.Task[]]@($Item.stdoutTask,$Item.stderrTask)
    $Item.streamsClosed=[Threading.Tasks.Task]::WaitAll($tasks,5000)
    $Item.stdout.Dispose();$Item.stderr.Dispose();$Item.finished=$true
    $result=[ordered]@{label=$Item.label;pid=$Item.pid;exitCode=$Item.process.ExitCode;forcedRootStop=$Item.forcedRootStop;streamsClosed=$Item.streamsClosed;stdout=$Item.stdoutPath;stderr=$Item.stderrPath;namespaceReport=$Item.namespaceReport}
    if(-not $Item.streamsClosed -or $Item.forcedRootStop -or $Item.process.ExitCode -notin $AllowedCodes){$result['accepted']=$false}else{$result['accepted']=$true}
    Write-NewJson ($runRoot+'\'+$Item.label+'.process.json') $result
    return $result
}
function Invoke-Captured([string]$File,[string[]]$Arguments,[string]$Label,[int[]]$AllowedCodes=@(0),[int]$Seconds=30) {
    $item=New-CapturedProcess $File $Arguments $Label
    if(-not $item.process.WaitForExit($Seconds*1000)){
        $item.forcedRootStop=$true
        $item.process.Kill()
        [void]$item.process.WaitForExit(15000)
    }
    $result=Complete-CapturedProcess $item $AllowedCodes
    if(-not $result.accepted){throw ('Bounded command failed; inspect '+$result.stderr)}
    return $result
}
function Read-JsonOutput([string]$Path) {
    $lines=@([IO.File]::ReadAllLines($Path)|Where-Object {$_.Trim()})
    if(-not $lines.Count){throw ('Missing JSON output: '+$Path)}
    return ($lines[-1]|ConvertFrom-Json)
}
function Get-FixtureState([string]$Directory,[string]$Label) {
    $code='const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");const root=process.argv[1];const sha=p=>crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");const manifest=JSON.parse(fs.readFileSync(path.join(root,".paseo-windows-btrfs-fixture.json"),"utf8"));const files={};for(const item of manifest.files){if(item.relative.includes("..")||path.win32.isAbsolute(item.relative))throw new Error("unsafe fixture member");files[item.relative]=sha(path.join(root,...item.relative.split("/")));}for(const name of [".paseo-windows-btrfs-owner.json",".paseo-windows-btrfs-fixture.json"])files[name]=sha(path.join(root,name));process.stdout.write(JSON.stringify({root,files,junctionTarget:fs.readlinkSync(path.join(root,"node_modules","fixture-lib")),marker:fs.readFileSync(path.join(root,"workspace-marker.txt"),"utf8"),watch:fs.readFileSync(path.join(root,"watch-probe.txt"),"utf8"),buildDirectoryPresent:fs.existsSync(path.join(root,".namespace-build"))})+"\n");'
    $result=Invoke-Captured $node @('--input-type=commonjs','-e',$code,$Directory) $Label
    return Read-JsonOutput $result.stdout
}
function Same-State($Left,$Right) {
    return (($Left|ConvertTo-Json -Depth 15 -Compress) -ceq ($Right|ConvertTo-Json -Depth 15 -Compress))
}
function Read-OutsideSource {
    try{
        $marker=[IO.File]::ReadAllText($source+'\workspace-marker.txt')
        $watch=[IO.File]::ReadAllText($source+'\watch-probe.txt')
        $value=[ordered]@{atUtc=[datetime]::UtcNow.ToString('o');marker=$marker;watch=$watch;passed=($marker -ceq "source`n" -and $watch -ceq "baseline`n");error=$null}
    }catch{$value=[ordered]@{atUtc=[datetime]::UtcNow.ToString('o');marker=$null;watch=$null;passed=$false;error=$_.Exception.Message}}
    $report.outsideSourceReads.Add($value)
}
function Test-LauncherReport([string]$Path) {
    $verdict=[ordered]@{executionVerified=$false;processCleanupVerified=$false;namespaceCleanupVerified=$false}
    if(-not (Test-Path -LiteralPath $Path -PathType Leaf)){return $verdict}
    $value=Get-Content -LiteralPath $Path -Raw|ConvertFrom-Json
    $fields=$value.PSObject.Properties.Name
    $bindRecorded=$fields -contains 'bindHresult'
    $bound=$bindRecorded -and [Convert]::ToUInt32($value.bindHresult.Substring(2),16) -lt 0x80000000L
    $removed=$fields -contains 'removeHresult' -and [Convert]::ToUInt32($value.removeHresult.Substring(2),16) -lt 0x80000000L
    $verdict.processCleanupVerified=$fields -contains 'processCleanupVerified' -and $fields -contains 'activeProcessesAfterStop' -and $value.processCleanupVerified -eq $true -and $value.activeProcessesAfterStop -eq 0
    # A rejected setup created no binding, so it needs no mapping-removal call.
    $verdict.namespaceCleanupVerified=$verdict.processCleanupVerified -and (($bindRecorded -and -not $bound) -or $removed)
    $verdict.executionVerified=$value.status -ceq 'passed' -and $fields -contains 'childExitCode' -and $value.childExitCode -eq 0 -and $bound
    return $verdict
}
function Invoke-MappedPair([string]$Phase,[hashtable]$Commands) {
    $items=@()
    foreach($id in @('A','B')){
        $namespaceReport=$runRoot+'\'+$Phase+'-'+$id+'.namespace.json'
        $arguments=@('--source',$source,'--target',$clones[$id],'--report',$namespaceReport,'--timeout-ms','120000','--')+@($Commands[$id])
        $items+=New-CapturedProcess ($ArtifactDir+'\NamespaceLauncher.exe') $arguments ($Phase+'-'+$id) $namespaceReport
    }
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while(@($items|Where-Object {-not $_.process.HasExited}).Count -and $timer.Elapsed.TotalSeconds -lt 150){
        Read-OutsideSource
        Start-Sleep -Milliseconds 100
    }
    foreach($item in $items){
        if(-not $item.process.HasExited){$item.forcedRootStop=$true;$item.process.Kill();[void]$item.process.WaitForExit(15000)}
    }
    $results=@()
    foreach($item in $items){
        $processResult=Complete-CapturedProcess $item
        $launcher=Test-LauncherReport $item.namespaceReport
        $results+=,[ordered]@{process=$processResult;namespaceExecutionVerified=$launcher.executionVerified;processCleanupVerified=$launcher.processCleanupVerified;namespaceCleanupVerified=$launcher.namespaceCleanupVerified}
    }
    Read-OutsideSource
    return $results
}
function Test-OwnedProcessCleanup {
    foreach($item in $ownedProcesses){
        if(-not $item.pid){continue}
        if($item.forcedRootStop -or -not $item.process.HasExited){return $false}
        if($item.namespaceReport){
            $launcher=Test-LauncherReport $item.namespaceReport
            if(-not $launcher.processCleanupVerified -or -not $launcher.namespaceCleanupVerified){return $false}
        }
    }
    return $true
}
function Stop-OwnedProcess($Item) {
    try{
        if($Item.pid -and -not $Item.process.HasExited){
            $Item.forcedRootStop=$true;$Item.process.Kill();[void]$Item.process.WaitForExit(15000)
            if($report){$report.status='failed';$report.processCleanupVerified=$false;$report.errors.Add('Stopped an owned root helper; descendant cleanup is unconfirmed')}
        }
        if(-not $Item.finished){
            if($Item.stdoutTask -and $Item.stderrTask){[void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($Item.stdoutTask,$Item.stderrTask),5000)}
            $Item.stdout.Dispose();$Item.stderr.Dispose();$Item.finished=$true
        }
    }catch{if($report){$report.status='failed';$report.processCleanupVerified=$false;$report.errors.Add($_.Exception.Message)}}
}

try{
    $guest=Assert-Guest
    $ArtifactDir=Assert-Below $ArtifactDir ($root+'\artifacts')
    if(-not (Test-Path -LiteralPath $ArtifactDir -PathType Container)){throw 'Artifact set directory is missing'}
    $required=@('NamespaceLauncher.exe','fixture.mjs','probe.mjs','BtrfsNative.cs')
    if(-not $SkipBuild){$required+='BuildProbe.cs'}
    $inputHashes=[ordered]@{}
    foreach($name in $required){
        $file=Assert-Below ($ArtifactDir+'\'+$name) $ArtifactDir
        if(-not (Test-Path -LiteralPath $file -PathType Leaf)){throw ('Artifact is missing: '+$name)}
        $inputHashes[$name]=Hash-File $file
    }
    foreach($file in @($node,$compiler)){if(-not (Test-Path -LiteralPath $file -PathType Leaf)){throw ('Native Windows tool is missing: '+$file)}}
    $inputHashes['node.exe']=Hash-File $node
    $inputHashes['csc.exe']=Hash-File $compiler
    $controller=Assert-Below $PSCommandPath $root
    $inputHashes['run-proof.ps1']=Hash-File $controller
    $runRoot=Assert-Below ($root+'\results\'+$RunId) ($root+'\results')
    if(Test-Path -LiteralPath $runRoot){throw 'Run id already exists; retained runs are never overwritten'}
    $null=New-Item -ItemType Directory -Path $runRoot
    Write-Owner $runRoot
    $barrier=$runRoot+'\barrier';$null=New-Item -ItemType Directory -Path $barrier;Write-Owner $barrier
    $reportPath=$runRoot+'\report.json'
    $report=[ordered]@{schema=1;kind='paseo-windows-btrfs-namespace-experiment';owner=$owner;vmId=$vmId;runId=$RunId;mode=$Mode;status='running';phase='preflight';sourceProtected=$false;outsideSourceReads=[Collections.Generic.List[object]]::new();namespaceProof=$null;nativeBuild=$null;errors=[Collections.Generic.List[string]]::new();retained=$true;startedAtUtc=[datetime]::UtcNow.ToString('o')}
    Save-Report

    # No native filesystem method is loaded before the guest identity gates above.
    Add-Type -Path ($ArtifactDir+'\BtrfsNative.cs')
    $osVolume=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::QueryVolume($runRoot)
    if($osVolume.FileSystem -ine 'NTFS'){throw 'OS reports must remain on the disposable NTFS system volume'}
    if($Mode -ceq 'BtrfsSnapshot'){
        $driver=@(Get-CimInstance Win32_SystemDriver -Filter "Name='btrfs'")
        if($driver.Count -ne 1 -or $driver[0].State -cne 'Running'){throw 'Pinned WinBtrfs driver is not running'}
        $driverHash=Hash-File 'C:\Windows\System32\drivers\btrfs.sys'
        if($driverHash -cne '3c46f0f82726e374cec3d2e36defd2c672c68903895a510a29762f6f93866797'){throw 'WinBtrfs driver bytes differ'}
        $dataBase='P:\namespace-lab'
        $volume=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::QueryVolume('P:\')
        if($volume.FileSystem -ine 'BTRFS' -or $volume.Root -ine 'P:\'){throw 'Expected dedicated Btrfs P volume'}
        if(Test-Path -LiteralPath $dataBase){
            $null=Assert-PlainPath $dataBase
            $dataOwner=Get-Content -LiteralPath ($dataBase+'\'+$ownerLeaf) -Raw|ConvertFrom-Json
            if($dataOwner.owner -cne $owner -or $dataOwner.kind -cne 'paseo-windows-btrfs-experiment-root'){throw 'Existing P namespace root is unowned'}
        }else{$null=New-Item -ItemType Directory -Path $dataBase;Write-Owner $dataBase}
    }else{
        $dataBase=$root+'\data'
        if(-not (Test-Path -LiteralPath $dataBase)){$null=New-Item -ItemType Directory -Path $dataBase}
        $null=Assert-PlainPath $dataBase
        $volume=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::QueryVolume($dataBase)
        if($volume.FileSystem -ine 'NTFS'){throw 'NTFS copy control requires NTFS'}
        $driverHash=$null
    }
    $dataRun=Assert-Below ($dataBase+'\'+$RunId) $dataBase
    if(Test-Path -LiteralPath $dataRun){throw 'Data run path already exists'}
    $source=$dataRun+'\source'
    $clones=@{A=($dataRun+'\a');B=($dataRun+'\b')}
    $plan=[ordered]@{schema=1;kind='paseo-windows-btrfs-namespace-plan';owner=$owner;vmId=$vmId;runId=$RunId;mode=$Mode;guest=$guest;artifacts=$ArtifactDir;controller=$controller;inputHashes=$inputHashes;osVolume=$osVolume;dataVolume=$volume;driverSha256=$driverHash;source=$source;clones=$clones;node=$node;compiler=$compiler;buildEnabled=(-not [bool]$SkipBuild);sourceMarker='source';cloneMarkers=@('A','B');requireCanonicalRealpaths=$true;repairCommandsRun=$false;retention='All source, clones and logs retained. No deletion, formatting or driver installation.';createdAtUtc=[datetime]::UtcNow.ToString('o')}
    Write-NewJson ($runRoot+'\plan.json') $plan
    $report.planSha256=Hash-File ($runRoot+'\plan.json')
    $report.phase='prepare-source';Save-Report
    $null=New-Item -ItemType Directory -Path $dataRun
    Write-Owner $dataRun
    if($Mode -ceq 'BtrfsSnapshot'){$sourceIdentity=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::CreateSubvolume($source)}else{$null=New-Item -ItemType Directory -Path $source;$sourceIdentity=$null}
    Write-Owner $source
    $fixture=Invoke-Captured $node @(($ArtifactDir+'\fixture.mjs'),'--root',$source,'--owner',$owner) 'create-fixture'
    $report.fixture=Read-JsonOutput $fixture.stdout
    $sourceBefore=Get-FixtureState $source 'source-before'
    if($sourceBefore.marker -cne "source`n" -or $sourceBefore.watch -cne "baseline`n" -or $sourceBefore.buildDirectoryPresent){throw 'Fresh source state differs'}
    $report.sourceBefore=$sourceBefore
    $ids=[ordered]@{source=$sourceIdentity}
    foreach($id in @('A','B')){
        if($Mode -ceq 'BtrfsSnapshot'){$ids[$id]=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::Snapshot($source,$clones[$id])}else{
            $null=Invoke-Captured ($env:WINDIR+'\System32\robocopy.exe') @($source,$clones[$id],'/E','/SL','/SJ','/R:0','/W:0','/NFL','/NDL','/NJH','/NJS','/NP') ('copy-'+$id) @(0,1,2,3,4,5,6,7) 60
            $ids[$id]=$null
        }
        $null=Assert-PlainPath $clones[$id]
        [IO.File]::WriteAllText(($clones[$id]+'\workspace-marker.txt'),$id+"`n",$utf8)
    }
    if($Mode -ceq 'BtrfsSnapshot'){
        if(@($ids.Values|ForEach-Object {$_.SubvolumeId}|Select-Object -Unique).Count -ne 3){throw 'Source and snapshots must have distinct native subvolume ids'}
    }
    $report.nativeIdentities=$ids
    $report.phase='concurrent-namespace-proof';Save-Report
    $commands=@{}
    foreach($id in @('A','B')){$commands[$id]=@($node,($ArtifactDir+'\probe.mjs'),'--root',$source,'--id',$id,'--owner',$owner,'--output',($runRoot+'\probe-'+$id+'.json'),'--barrier',$barrier)}
    $pair=Invoke-MappedPair 'proof' $commands
    $report.namespaceProof=$pair
    $probePassed=$true
    foreach($id in @('A','B')){
        $probePath=$runRoot+'\probe-'+$id+'.json'
        if(-not (Test-Path -LiteralPath $probePath -PathType Leaf)){$probePassed=$false;continue}
        $probe=Get-Content -LiteralPath $probePath -Raw|ConvertFrom-Json
        if($probe.status -cne 'passed' -or $probe.id -cne $id -or $probe.owner -cne $owner){$probePassed=$false}
    }
    if(-not $probePassed -or @($pair|Where-Object {-not $_.process.accepted -or -not $_.namespaceExecutionVerified -or -not $_.namespaceCleanupVerified}).Count){throw 'Concurrent canonical-path proof failed; inspect all retained per-process reports'}
    $sourceAfterProof=Get-FixtureState $source 'source-after-proof'
    if(-not (Same-State $sourceBefore $sourceAfterProof)){throw 'Original source changed during namespace proof'}
    if(@($report.outsideSourceReads|Where-Object {-not $_.passed}).Count){throw 'Outside source reads failed or observed a clone binding'}

    if(-not $SkipBuild){
        $report.phase='native-compiler-proof';Save-Report
        $buildCode='const fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process");const [root,id,compiler,source]=process.argv.slice(1);const dir=path.join(root,".namespace-build");fs.mkdirSync(dir);const exe=path.join(dir,"BuildProbe.exe");const c=cp.spawnSync(compiler,["/nologo","/target:exe","/platform:x64","/out:"+exe,source],{encoding:"utf8",windowsHide:true,timeout:30000});if(c.error||c.status!==0)throw new Error(c.error?.message||c.stderr||c.stdout||"compile failed");const p=cp.spawnSync(exe,[root,id],{encoding:"utf8",windowsHide:true,timeout:15000});if(p.error||p.status!==0)throw new Error(p.error?.message||p.stderr||p.stdout||"native program failed");process.stdout.write(JSON.stringify({kind:"native-compiler-proof",id,compilerExit:c.status,programExit:p.status,program:JSON.parse(p.stdout.trim()),output:exe})+"\n");'
        $commands=@{}
        foreach($id in @('A','B')){$commands[$id]=@($node,'--input-type=commonjs','-e',$buildCode,$source,$id,$compiler,($ArtifactDir+'\BuildProbe.cs'))}
        $buildPair=Invoke-MappedPair 'build' $commands
        $buildReports=@()
        foreach($id in @('A','B')){
            $value=Read-JsonOutput ($runRoot+'\build-'+$id+'.stdout.log')
            $physicalExe=$clones[$id]+'\.namespace-build\BuildProbe.exe'
            if($value.id -cne $id -or -not $value.program.passed -or $value.program.marker -cne $id -or -not (Test-Path -LiteralPath $physicalExe -PathType Leaf)){throw 'Compiled native program did not stay in its own clone'}
            $buildReports+=,[ordered]@{id=$id;result=$value;physicalExecutable=$physicalExe;executableSha256=(Hash-File $physicalExe)}
        }
        $report.nativeBuild=[ordered]@{processes=$buildPair;programs=$buildReports}
        if(@($buildPair|Where-Object {-not $_.process.accepted -or -not $_.namespaceExecutionVerified -or -not $_.namespaceCleanupVerified}).Count){throw 'Native compiler process cleanup or execution failed'}
    }else{$report.nativeBuild=[ordered]@{status='not-run';reason='Explicit SkipBuild flag'}}
    $sourceAfter=Get-FixtureState $source 'source-after-all'
    $report.sourceAfter=$sourceAfter
    $report.sourceProtected=Same-State $sourceBefore $sourceAfter
    if(-not $report.sourceProtected -or @($report.outsideSourceReads|Where-Object {-not $_.passed}).Count){throw 'Source protection or outside-process view check failed'}
    foreach($name in $required){if((Hash-File ($ArtifactDir+'\'+$name)) -cne $inputHashes[$name]){throw 'Artifacts changed while the proof ran'}}
    if((Hash-File $controller) -cne $inputHashes['run-proof.ps1']){throw 'Controller changed while the proof ran'}
    $report.phase='complete';$report.status='passed';$report.processCleanupVerified=$true
}catch{
    if($report){$report.status='failed';$report.errors.Add($_.Exception.ToString())}else{throw}
}finally{
    foreach($item in @($ownedProcesses.ToArray())){Stop-OwnedProcess $item}
    # Preserve the deciding source bytes even when a child failed its path gates.
    # This happens only after both owned root launchers have exited or been stopped.
    if($report -and $report.Contains('sourceBefore')){
        $beforeForensics=$ownedProcesses.Count
        try{
            $sourceFinal=Get-FixtureState $source 'source-final-forensics'
            $report.sourceAfter=$sourceFinal
            $report.sourceProtected=Same-State $report.sourceBefore $sourceFinal
            if(-not $report.sourceProtected){$report.status='failed';$report.errors.Add('Final source hashes or markers differ')}
        }catch{$report.status='failed';$report.sourceProtected=$false;$report.errors.Add('Final source inspection failed: '+$_.Exception.Message)}
        for($index=$beforeForensics;$index -lt $ownedProcesses.Count;$index++){Stop-OwnedProcess $ownedProcesses[$index]}
    }
    if($report){
        try{$report.processCleanupVerified=Test-OwnedProcessCleanup}
        catch{$report.processCleanupVerified=$false;$report.errors.Add('Cleanup evidence inspection failed: '+$_.Exception.Message)}
    }
    foreach($item in $ownedProcesses){$item.process.Dispose()}
    if($report){
        $report.finishedAtUtc=[datetime]::UtcNow.ToString('o')
        Save-Report
        [ordered]@{status=$report.status;mode=$Mode;runId=$RunId;sourceProtected=$report.sourceProtected;results=$runRoot;report=$reportPath;retained=$true}|ConvertTo-Json
    }
}
if($report -and $report.status -cne 'passed'){exit 1}
