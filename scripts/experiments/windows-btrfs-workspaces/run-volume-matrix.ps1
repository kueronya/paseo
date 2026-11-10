#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{2,63}$')][string]$RunId,
    [Parameter(Mandatory)][string]$ArtifactDir
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root='C:\PaseoNamespaceLab'
$owner='e27b8dab-739e-436c-a5bf-577383a9ad83'
$vmId='a70fed6f-8f7a-46e1-8bf9-35497570cafc'
$originVmId='e40cf8df-bf6e-4175-b674-6a46e9bdc309'
$ownerLeaf='.paseo-windows-btrfs-owner.json'
$node='C:\PaseoSnapshotLab\tools\node-v24.22.2-win-x64\node.exe'
$utf8=[Text.UTF8Encoding]::new($false)
$ownedProcesses=[Collections.Generic.List[object]]::new()
$report=$null
$reportPath=$null

function Assert-PlainPath([string]$Value) {
    if($Value -notmatch '^[A-Za-z]:\\' -or $Value.Substring(2).Contains(':')){throw 'An absolute local path without alternate streams is required'}
    $full=[IO.Path]::GetFullPath($Value)
    $current=$full
    while($current){
        if((Test-Path -LiteralPath $current) -and ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw ('Linked operation path refused: '+$current)}
        $parent=[IO.Path]::GetDirectoryName($current)
        if(-not $parent -or $parent -eq $current){break}
        $current=$parent
    }
    return $full
}
function Assert-Below([string]$Value,[string]$Parent) {
    $full=Assert-PlainPath $Value
    if(-not $full.StartsWith($Parent.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Path escaped its owned root'}
    return $full
}
function Hash-File([string]$Path) {return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()}
function Write-NewText([string]$Path,[string]$Value) {
    $null=Assert-PlainPath $Path
    $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
    try{$bytes=$utf8.GetBytes($Value);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Write-NewJson([string]$Path,$Value) {Write-NewText $Path ($Value|ConvertTo-Json -Depth 25)}
function Save-Report {
    if(-not $reportPath){return}
    $temporary=$reportPath+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    Write-NewJson $temporary $report
    [IO.File]::Move($temporary,$reportPath,$true)
}
function Write-Owner([string]$Directory) {Write-NewJson ($Directory+'\'+$ownerLeaf) ([ordered]@{schema=1;kind='paseo-windows-btrfs-experiment-root';owner=$owner})}
function Assert-Guest {
    if($PSVersionTable.PSEdition -ne 'Core' -or -not [Environment]::Is64BitProcess -or $env:OS -cne 'Windows_NT'){throw 'Run only in x64 PowerShell 7 inside the namespace lab guest'}
    $null=Assert-PlainPath ($root+'\owner.json')
    $null=Assert-PlainPath 'C:\PaseoSnapshotLab\guest.json'
    $current=Get-Content -LiteralPath ($root+'\owner.json') -Raw|ConvertFrom-Json
    $legacy=Get-Content -LiteralPath 'C:\PaseoSnapshotLab\guest.json' -Raw|ConvertFrom-Json
    $machine=Get-CimInstance Win32_ComputerSystem
    $product=Get-CimInstance Win32_ComputerSystemProduct
    if($machine.Manufacturer.Trim() -cne 'Microsoft Corporation' -or $machine.Model.Trim() -cne 'Virtual Machine' -or $env:COMPUTERNAME -cne 'PASEO-SNAPLAB'){throw 'Exact Hyper-V guest hardware and hostname are required'}
    if($current.schema -ne 1 -or $current.kind -cne 'paseo-windows-namespace-guest' -or $current.owner -cne $owner -or $current.vmId -ine $vmId -or $current.originVmId -ine $originVmId -or $current.hostDriversAllowed -ne $false -or $current.hostFolderSharesAllowed -ne $false -or $current.physicalDisksAllowed -ne $false){throw 'New namespace guest ownership record differs'}
    if($legacy.schema -ne 1 -or $legacy.vmId -ine $originVmId -or $legacy.purpose -cne 'Disposable Payload SQLite filesystem snapshot lab' -or $legacy.hostDriversAllowed -ne $false -or $legacy.hostFolderSharesAllowed -ne $false -or $legacy.physicalDisksAllowed -ne $false){throw 'Original disposable guest lineage differs'}
    if(($current.PSObject.Properties.Name -contains 'hardwareUuid') -and $current.hardwareUuid -ine $product.UUID){throw 'Guest hardware UUID differs from the owner record'}
    return [ordered]@{owner=$owner;vmId=$vmId;originVmId=$originVmId;hardwareUuid=$product.UUID;manufacturer=$machine.Manufacturer;model=$machine.Model;computerName=$env:COMPUTERNAME;ownerRecordSha256=(Hash-File ($root+'\owner.json'));legacyRecordSha256=(Hash-File 'C:\PaseoSnapshotLab\guest.json')}
}
function Get-OutsideState {
    $state=[ordered]@{}
    foreach($filesystem in @('NTFS','BTRFS')){
        foreach($role in @('source','target')){
            $directory=if($role -ceq 'source'){$sources[$filesystem]}else{$targets[$filesystem]}
            $null=Assert-PlainPath $directory
            $state[$filesystem+'-'+$role]=[ordered]@{path=$directory;marker=[IO.File]::ReadAllText($directory+'\marker.txt');markerSha256=(Hash-File ($directory+'\marker.txt'));ownerSha256=(Hash-File ($directory+'\'+$ownerLeaf))}
        }
    }
    return $state
}
function Invoke-MatrixRow([string]$From,[string]$To) {
    $label=$From.ToLowerInvariant()+'-to-'+$To.ToLowerInvariant()
    $nativePath=$runRoot+'\'+$label+'.namespace.json'
    $code='const fs=require("node:fs"),path=require("node:path");const root=process.argv[1];const value={cwd:process.cwd(),absolute:fs.readFileSync(path.join(root,"marker.txt"),"utf8"),relative:fs.readFileSync("marker.txt","utf8"),realpath:fs.realpathSync.native(root)};const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();value.passed=value.absolute==="target"&&value.relative==="target"&&same(value.cwd,root)&&same(value.realpath,root);process.stdout.write(JSON.stringify(value)+"\n");if(!value.passed)process.exitCode=2;'
    $si=[Diagnostics.ProcessStartInfo]::new()
    $si.FileName=$ArtifactDir+'\NamespaceLauncher.exe';$si.WorkingDirectory=$env:WINDIR+'\System32'
    $si.UseShellExecute=$false;$si.CreateNoWindow=$true;$si.RedirectStandardOutput=$true;$si.RedirectStandardError=$true
    $si.Environment['PASEO_WINDOWS_SNAPSHOT_EXPERIMENT']='1'
    foreach($argument in @('--source',$sources[$From],'--target',$targets[$To],'--report',$nativePath,'--timeout-ms','30000','--',$node,'-e',$code,$sources[$From])){$si.ArgumentList.Add($argument)}
    $process=[Diagnostics.Process]::new();$process.StartInfo=$si
    $item=[pscustomobject]@{process=$process;pid=$null;forcedRootStop=$false;namespaceReport=$nativePath}
    $ownedProcesses.Add($item)
    if(-not $process.Start()){throw 'Cannot start owned matrix helper'}
    $item.pid=$process.Id
    $stdoutTask=$process.StandardOutput.ReadToEndAsync();$stderrTask=$process.StandardError.ReadToEndAsync()
    if(-not $process.WaitForExit(55000)){
        $item.forcedRootStop=$true;$process.Kill();[void]$process.WaitForExit(15000)
        throw 'Owned matrix helper deadline exceeded; descendant cleanup is unconfirmed'
    }
    if(-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask,$stderrTask),5000)){throw 'Matrix log streams did not close; descendant cleanup is unconfirmed'}
    $stdout=$stdoutTask.GetAwaiter().GetResult();$stderr=$stderrTask.GetAwaiter().GetResult()
    Write-NewText ($runRoot+'\'+$label+'.stdout.log') $stdout
    Write-NewText ($runRoot+'\'+$label+'.stderr.log') $stderr
    $native=Get-Content -LiteralPath $nativePath -Raw|ConvertFrom-Json
    $fields=$native.PSObject.Properties.Name
    $bound=$fields -contains 'bindHresult' -and [Convert]::ToUInt32($native.bindHresult.Substring(2),16) -lt 0x80000000L
    $removed=$fields -contains 'removeHresult' -and [Convert]::ToUInt32($native.removeHresult.Substring(2),16) -lt 0x80000000L
    $clean=$fields -contains 'processCleanupVerified' -and $fields -contains 'activeProcessesAfterStop' -and $native.processCleanupVerified -eq $true -and $native.activeProcessesAfterStop -eq 0 -and ((-not $bound) -or $removed)
    $proof=$null
    $status='failed'
    if($native.status -ceq 'passed' -and $process.ExitCode -eq 0 -and $bound -and $clean){
        $proof=$stdout.Trim()|ConvertFrom-Json
        if($proof.passed -eq $true){$status='supported'}
    }elseif(($fields -contains 'bindHresult') -and $native.bindHresult -ceq '0x801F000F' -and $clean -and -not ($fields -contains 'bootstrapPid')){$status='attachment-refused'}
    return [ordered]@{from=$From;to=$To;source=$sources[$From];target=$targets[$To];status=$status;expected=[ordered]@{bindingSupported=$true;cloneMarker='target';canonicalPaths=$true;cleanupVerified=$true};expectedBehaviorObserved=($status -ceq 'supported');pid=$item.pid;exitCode=$process.ExitCode;processCleanupVerified=$clean;proof=$proof;nativeReport=$nativePath;native=$native;stdout=($runRoot+'\'+$label+'.stdout.log');stderr=($runRoot+'\'+$label+'.stderr.log')}
}

try{
    $guest=Assert-Guest
    $ArtifactDir=Assert-Below $ArtifactDir ($root+'\artifacts')
    if(-not (Test-Path -LiteralPath $ArtifactDir -PathType Container)){throw 'Artifact set directory is missing'}
    $controller=Assert-Below $PSCommandPath $root
    $inputHashes=[ordered]@{}
    foreach($file in @(($ArtifactDir+'\NamespaceLauncher.exe'),($ArtifactDir+'\BtrfsNative.cs'),$node,$controller)){
        $null=Assert-PlainPath $file
        if(-not (Test-Path -LiteralPath $file -PathType Leaf)){throw 'A required matrix input is missing'}
        $inputHashes[$file]=Hash-File $file
    }
    $dataOwnerPath=Assert-PlainPath ('P:\namespace-lab\'+$ownerLeaf)
    $dataOwner=Get-Content -LiteralPath $dataOwnerPath -Raw|ConvertFrom-Json
    if($dataOwner.schema -ne 1 -or $dataOwner.kind -cne 'paseo-windows-btrfs-experiment-root' -or $dataOwner.owner -cne $owner){throw 'Owned Btrfs namespace root is required'}
    Add-Type -Path ($ArtifactDir+'\BtrfsNative.cs')
    $volumes=[ordered]@{NTFS=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::QueryVolume($root);BTRFS=[Paseo.WindowsBtrfs.Experiment.BtrfsNative]::QueryVolume('P:\')}
    if($volumes.NTFS.FileSystem -ine 'NTFS' -or $volumes.NTFS.Root -ine 'C:\' -or $volumes.BTRFS.FileSystem -ine 'BTRFS' -or $volumes.BTRFS.Root -ine 'P:\'){throw 'Expected disposable NTFS C and Btrfs P volumes'}
    $driver=@(Get-CimInstance Win32_SystemDriver -Filter "Name='btrfs'")
    $driverHash=Hash-File 'C:\Windows\System32\drivers\btrfs.sys'
    if($driver.Count -ne 1 -or $driver[0].State -cne 'Running' -or $driverHash -cne '3c46f0f82726e374cec3d2e36defd2c672c68903895a510a29762f6f93866797'){throw 'Pinned WinBtrfs driver is not running or its bytes differ'}
    $runRoot=Assert-Below ($root+'\results\'+$RunId) ($root+'\results')
    $dataRoots=[ordered]@{NTFS=(Assert-Below ($root+'\data\'+$RunId) ($root+'\data'));BTRFS=(Assert-Below ('P:\namespace-lab\'+$RunId) 'P:\namespace-lab')}
    foreach($directory in @($runRoot,$dataRoots.NTFS,$dataRoots.BTRFS)){if(Test-Path -LiteralPath $directory){throw 'Fresh matrix run and data paths are required'}}
    $sources=[ordered]@{NTFS=($dataRoots.NTFS+'\source');BTRFS=($dataRoots.BTRFS+'\source')}
    $targets=[ordered]@{NTFS=($dataRoots.NTFS+'\target');BTRFS=($dataRoots.BTRFS+'\target')}
    $null=New-Item -ItemType Directory -Path $runRoot;Write-Owner $runRoot
    $reportPath=$runRoot+'\report.json'
    $report=[ordered]@{schema=1;kind='paseo-windows-namespace-volume-matrix';owner=$owner;vmId=$vmId;runId=$RunId;status='running';sourceTargetsUnchanged=$false;processCleanupVerified=$false;results=[Collections.Generic.List[object]]::new();errors=[Collections.Generic.List[string]]::new();retained=$true;startedAtUtc=[datetime]::UtcNow.ToString('o')}
    $plan=[ordered]@{schema=1;kind='paseo-windows-namespace-volume-matrix-plan';owner=$owner;vmId=$vmId;runId=$RunId;guest=$guest;artifacts=$ArtifactDir;inputHashes=$inputHashes;volumes=$volumes;driverSha256=$driverHash;sources=$sources;targets=$targets;projectAccess='Read-only marker/cwd/realpath queries; no project edits';retention='All owned paths and reports retained. No deletion, formatting, force attachment or driver changes.';createdAtUtc=[datetime]::UtcNow.ToString('o')}
    Write-NewJson ($runRoot+'\plan.json') $plan
    $report.planSha256=Hash-File ($runRoot+'\plan.json');Save-Report
    foreach($filesystem in @('NTFS','BTRFS')){
        $null=New-Item -ItemType Directory -Path $dataRoots[$filesystem];Write-Owner $dataRoots[$filesystem]
        foreach($role in @('source','target')){
            $directory=if($role -ceq 'source'){$sources[$filesystem]}else{$targets[$filesystem]}
            $null=New-Item -ItemType Directory -Path $directory;Write-Owner $directory
            Write-NewText ($directory+'\marker.txt') $role
        }
    }
    $report.before=Get-OutsideState;Save-Report
    foreach($from in @('NTFS','BTRFS')){foreach($to in @('NTFS','BTRFS')){$report.results.Add((Invoke-MatrixRow $from $to));Save-Report}}
    $report.after=Get-OutsideState
    $report.sourceTargetsUnchanged=($report.before|ConvertTo-Json -Depth 8 -Compress) -ceq ($report.after|ConvertTo-Json -Depth 8 -Compress)
    foreach($file in $inputHashes.Keys){if((Hash-File $file) -cne $inputHashes[$file]){throw 'A matrix input changed during execution'}}
    if(-not $report.sourceTargetsUnchanged){throw 'Outside source or target markers changed'}
    if(@($report.results|Where-Object {$_.status -ceq 'failed'}).Count){$report.status='failed'}
    elseif(@($report.results|Where-Object {$_.status -cne 'supported'}).Count){$report.status='unsupported'}
    else{$report.status='passed'}
}catch{
    if($report){$report.status='failed';$report.errors.Add($_.Exception.ToString())}else{throw}
}finally{
    $cleanup=$true
    foreach($item in $ownedProcesses){
        try{
            if($item.pid -and -not $item.process.HasExited){$item.forcedRootStop=$true;$item.process.Kill();[void]$item.process.WaitForExit(15000)}
            if($item.pid){
                if($item.forcedRootStop -or -not $item.process.HasExited -or -not (Test-Path -LiteralPath $item.namespaceReport -PathType Leaf)){$cleanup=$false}
                else{$native=Get-Content -LiteralPath $item.namespaceReport -Raw|ConvertFrom-Json;if(-not ($native.PSObject.Properties.Name -contains 'processCleanupVerified') -or $native.processCleanupVerified -ne $true -or $native.activeProcessesAfterStop -ne 0){$cleanup=$false}}
            }
        }catch{$cleanup=$false;if($report){$report.errors.Add('Owned helper cleanup evidence failed: '+$_.Exception.Message)}}
        $item.process.Dispose()
    }
    if($report){
        $report.processCleanupVerified=$cleanup
        if(-not $cleanup){$report.status='failed';$report.errors.Add('Owned helper descendant cleanup is unconfirmed')}
        if($report.Contains('before')){
            try{$report.after=Get-OutsideState;$report.sourceTargetsUnchanged=($report.before|ConvertTo-Json -Depth 8 -Compress) -ceq ($report.after|ConvertTo-Json -Depth 8 -Compress);if(-not $report.sourceTargetsUnchanged){$report.status='failed';$report.errors.Add('Final source or target marker evidence differs')}}
            catch{$report.status='failed';$report.sourceTargetsUnchanged=$false;$report.errors.Add('Final marker inspection failed: '+$_.Exception.Message)}
        }
        $report.finishedAtUtc=[datetime]::UtcNow.ToString('o');Save-Report
        [ordered]@{status=$report.status;runId=$RunId;sourceTargetsUnchanged=$report.sourceTargetsUnchanged;processCleanupVerified=$report.processCleanupVerified;report=$reportPath;retained=$true}|ConvertTo-Json
    }
}
if($report -and $report.status -cne 'passed'){exit 1}
