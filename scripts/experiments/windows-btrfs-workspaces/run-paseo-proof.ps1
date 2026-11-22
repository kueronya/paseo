#requires -Version 7
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{2,63}$')][string]$CoreRunId,
 [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]{2,63}$')][string]$RunId,
 [Parameter(Mandatory)][string]$ArtifactDir,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$RuntimeArchiveSha256,
 [string]$RuntimeRoot='',
 [ValidatePattern('^[a-f0-9]{64}$')][string]$RuntimeManifestSha256='9a6d342d666db6058a8c9fe1a49efe67801db2fc9bf728ff1a1d1bf04ef218b3',
 [ValidateRange(1025,65535)][int]$PortA=6791,
 [ValidateRange(1025,65535)][int]$PortB=6792
)
$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$lab='C:\PaseoNamespaceLab';$owner='e27b8dab-739e-436c-a5bf-577383a9ad83';$vm='a70fed6f-8f7a-46e1-8bf9-35497570cafc'
$node='C:\PaseoSnapshotLab\tools\node-v24.22.2-win-x64\node.exe';$git='C:\PaseoSnapshotLab\tools\git\cmd\git.exe'
$ownerLeaf='.paseo-windows-btrfs-owner.json';$utf8=[Text.UTF8Encoding]::new($false)
$items=[Collections.Generic.List[object]]::new();$report=$null;$reportPath=$null;$source=$null;$sourceBefore=$null
function Plain([string]$Value){
 if($Value -notmatch '^[A-Za-z]:\\' -or $Value.Substring(2).Contains(':')){throw 'Absolute local paths without alternate streams required'}
 $full=[IO.Path]::GetFullPath($Value);$walk=$full
 while($walk){if((Test-Path -LiteralPath $walk) -and ((Get-Item -LiteralPath $walk -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw ('Linked operation path refused: '+$walk)};$walk=[IO.Path]::GetDirectoryName($walk)}
 return $full
}
function Below([string]$Value,[string]$Parent){$full=Plain $Value;if(-not $full.StartsWith($Parent.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Path escaped owned root'};return $full}
function Hash([string]$File){return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()}
function New-Text([string]$File,[string]$Text){$null=Plain $File;$s=[IO.File]::Open($File,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read);try{$b=$utf8.GetBytes($Text);$s.Write($b,0,$b.Length);$s.Flush($true)}finally{$s.Dispose()}}
function New-Json([string]$File,$Value){New-Text $File ($Value|ConvertTo-Json -Depth 35)}
function Save{if($reportPath){$temporary=$reportPath+'.'+[guid]::NewGuid().ToString('N')+'.tmp';New-Json $temporary $report;[IO.File]::Move($temporary,$reportPath,$true)}}
function Owner([string]$Directory){New-Json ($Directory+'\'+$ownerLeaf) ([ordered]@{schema=1;kind='paseo-windows-btrfs-experiment-root';owner=$owner})}
function Check-Owner([string]$Directory){$null=Plain $Directory;$v=Get-Content -LiteralPath ($Directory+'\'+$ownerLeaf) -Raw|ConvertFrom-Json;if($v.schema -ne 1 -or $v.kind -cne 'paseo-windows-btrfs-experiment-root' -or $v.owner -cne $owner){throw 'Experiment directory ownership differs'}}
function Source-State{
 $fixture=Get-Content -LiteralPath ($source+'\.paseo-windows-btrfs-fixture.json') -Raw|ConvertFrom-Json;$files=[ordered]@{}
 foreach($entry in $fixture.files){$file=Below ($source+'\'+$entry.relative) $source;$files[$entry.relative]=Hash $file}
 foreach($leaf in @($ownerLeaf,'.paseo-windows-btrfs-fixture.json')){$files[$leaf]=Hash ($source+'\'+$leaf)}
 return [ordered]@{files=$files;entries=@(Get-ChildItem -LiteralPath $source -Force|Select-Object -ExpandProperty Name|Sort-Object);marker=[IO.File]::ReadAllText($source+'\workspace-marker.txt');watch=[IO.File]::ReadAllText($source+'\watch-probe.txt');gitPresent=(Test-Path -LiteralPath ($source+'\.git'));buildPresent=(Test-Path -LiteralPath ($source+'\.namespace-build'))}
}
function Start-Owned([string]$Exe,[string[]]$Arguments,[string]$Label,[hashtable]$Environment){
 $si=[Diagnostics.ProcessStartInfo]::new();$si.FileName=$Exe;$si.UseShellExecute=$false;$si.CreateNoWindow=$true;$si.WorkingDirectory=$runRoot;$si.RedirectStandardOutput=$true;$si.RedirectStandardError=$true
 foreach($arg in $Arguments){$si.ArgumentList.Add($arg)}
 if($Environment){$si.Environment.Clear();foreach($key in $Environment.Keys){$si.Environment[$key]=$Environment[$key]}}else{$si.Environment['PASEO_WINDOWS_SNAPSHOT_EXPERIMENT']='1'}
 $p=[Diagnostics.Process]::new();$p.StartInfo=$si
 $out=[IO.File]::Open($runRoot+'\'+$Label+'.stdout.log',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read);$err=[IO.File]::Open($runRoot+'\'+$Label+'.stderr.log',[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
 $item=[pscustomobject]@{label=$Label;process=$p;stdout=$out;stderr=$err;outTask=$null;errTask=$null;closed=$false;forced=$false;pid=$null};$items.Add($item)
 if(-not $p.Start()){throw ('Could not start '+$Label)};$item.pid=$p.Id;$item.outTask=$p.StandardOutput.BaseStream.CopyToAsync($out);$item.errTask=$p.StandardError.BaseStream.CopyToAsync($err);return $item
}
function Finish-Owned($Item){
 if(-not $Item.process.HasExited){throw ('Owned process still running: '+$Item.label)}
 $drained=[Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($Item.outTask,$Item.errTask),5000);$Item.stdout.Dispose();$Item.stderr.Dispose();$Item.closed=$true
 $value=[ordered]@{label=$Item.label;pid=$Item.pid;exitCode=$Item.process.ExitCode;streamsDrained=$drained;forced=$Item.forced}
 if(-not $drained -or $Item.forced -or $Item.process.ExitCode -ne 0){throw ('Owned process failed: '+$Item.label+'; inspect retained stdout/stderr')};return $value
}
function Git([string]$Clone,[string[]]$Arguments,[string]$Label){
 $hooks='core.hooksPath='+$runRoot+'\no-hooks'
 $item=Start-Owned $git (@('-c',$hooks,'-c','core.autocrlf=false','-C',$Clone)+$Arguments) $Label $baseEnv
 if(-not $item.process.WaitForExit(20000)){$item.forced=$true;$item.process.Kill();[void]$item.process.WaitForExit(10000)}
 $null=Finish-Owned $item
}
try{
 if($PSVersionTable.PSEdition -cne 'Core' -or -not [Environment]::Is64BitProcess -or $env:OS -cne 'Windows_NT'){throw 'Windows x64 PowerShell 7 guest required'}
 $null=Plain ($lab+'\owner.json');$marker=Get-Content -LiteralPath ($lab+'\owner.json') -Raw|ConvertFrom-Json;$machine=Get-CimInstance Win32_ComputerSystem
 if($marker.schema -ne 1 -or $marker.kind -cne 'paseo-windows-namespace-guest' -or $marker.owner -cne $owner -or $marker.vmId -ine $vm -or $marker.originVmId -ine 'e40cf8df-bf6e-4175-b674-6a46e9bdc309' -or $marker.sourceCheckpointId -ine '209d5023-b8af-4b05-b32f-9e7e5910a9c5' -or $marker.hostDriversAllowed -ne $false -or $marker.hostFolderSharesAllowed -ne $false -or $marker.physicalDisksAllowed -ne $false -or $machine.Manufacturer.Trim() -cne 'Microsoft Corporation' -or $machine.Model.Trim() -cne 'Virtual Machine' -or $env:COMPUTERNAME -cne 'PASEO-SNAPLAB'){throw 'Exact owned disposable namespace guest required'}
 if($PortA -eq $PortB -or $PortA -eq 6767 -or $PortB -eq 6767){throw 'Two distinct non-production ports required'}
 foreach($port in @($PortA,$PortB)){$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port);try{$listener.Start()}finally{$listener.Stop()}}
 $coreRoot=Below ($lab+'\results\'+$CoreRunId) ($lab+'\results');$core=Get-Content -LiteralPath ($coreRoot+'\report.json') -Raw|ConvertFrom-Json;$plan=Get-Content -LiteralPath ($coreRoot+'\plan.json') -Raw|ConvertFrom-Json
 if($core.status -cne 'passed' -or -not $core.sourceProtected -or -not $core.processCleanupVerified -or $core.runId -cne $CoreRunId -or $plan.owner -cne $owner -or $plan.vmId -ine $vm -or $plan.runId -cne $CoreRunId -or (Hash ($coreRoot+'\plan.json')) -cne $core.planSha256){throw 'A passed, unchanged core proof is required'}
 $source=Plain $plan.source;Check-Owner $source;$clones=@{A=(Plain $plan.clones.A);B=(Plain $plan.clones.B)}
 foreach($id in @('A','B')){Check-Owner $clones[$id];if([IO.File]::ReadAllText($clones[$id]+'\workspace-marker.txt').Trim() -cne $id -or (Test-Path -LiteralPath ($clones[$id]+'\.git'))){throw 'Expected fresh retained A/B clone without Git metadata'}}
 $sourceBefore=Source-State;if($sourceBefore.marker -cne "source`n" -or $sourceBefore.gitPresent -or $sourceBefore.buildPresent){throw 'Core source differs'}
 $ArtifactDir=Below $ArtifactDir ($lab+'\artifacts');$probe=Plain ($ArtifactDir+'\paseo-probe.mjs');$orchestratorPath=Plain ($ArtifactDir+'\paseo-orchestrator.mjs');$helper=Plain ($plan.artifacts+'\NamespaceLauncher.exe')
 if((Hash $helper) -cne $plan.inputHashes.'NamespaceLauncher.exe'){throw 'Tested helper hash differs'}
 foreach($file in @($node,$git,$probe,$orchestratorPath)){if(-not (Test-Path -LiteralPath $file -PathType Leaf)){throw ('Missing owned guest tool: '+$file)}}
 $runRoot=Below ($lab+'\results\'+$RunId) ($lab+'\results');if(Test-Path -LiteralPath $runRoot){throw 'Fresh Paseo run id required'};$null=New-Item -ItemType Directory -Path $runRoot;Owner $runRoot
 $reportPath=$runRoot+'\report.json';$report=[ordered]@{schema=1;kind='paseo-windows-mapped-daemons-integration';owner=$owner;vmId=$vm;coreRunId=$CoreRunId;runId=$RunId;mode=$plan.mode;canonicalRoot=$source;status='running';phase='prepare';sourceProtected=$false;sourceBefore=$sourceBefore;sourceAfter=$null;runtimeArchiveSha256=$RuntimeArchiveSha256;probeSha256=(Hash $probe);helperSha256=(Hash $helper);processes=@();proofs=@();errors=[Collections.Generic.List[string]]::new();retained=$true;startedAtUtc=[datetime]::UtcNow.ToString('o')};Save
 if($RuntimeRoot){$runtime=Below $RuntimeRoot ($lab+'\artifacts')}else{
 $archive=Plain ($ArtifactDir+'\runtime-conpty-fix.zip');if((Hash $archive) -cne $RuntimeArchiveSha256){throw 'Runtime archive hash differs'}
 $runtime=$runRoot+'\runtime';$null=New-Item -ItemType Directory -Path $runtime
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($archive)
 try{foreach($entry in $zip.Entries){$target=Below ([IO.Path]::Combine($runtime,$entry.FullName)) $runtime;if($entry.FullName.Contains('\') -or $entry.FullName.Split('/') -contains '..'){throw 'Unsafe runtime zip entry'};if(-not $entry.Name){throw 'Directory-only zip entries not expected'};$null=New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force;[IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target,$false)}}finally{$zip.Dispose()}
 }
 if((Hash ($runtime+'\runtime-manifest.json')) -cne $RuntimeManifestSha256){throw 'Runtime manifest hash differs'}
 $runtimeManifest=Get-Content -LiteralPath ($runtime+'\runtime-manifest.json') -Raw|ConvertFrom-Json
 if($runtimeManifest.kind -cne 'paseo-windows-btrfs-current-checkout-runtime' -or $runtimeManifest.platform -cne 'win32' -or $runtimeManifest.arch -cne 'x64'){throw 'Wrong extracted runtime'}
 foreach($file in $runtimeManifest.files){$target=Below ($runtime+'\'+$file.path) $runtime;if((Hash $target) -cne $file.sha256){throw 'Extracted runtime file hash differs'}}
 $report.runtimeSource=$runtimeManifest.source;$report.runtimeManifestSha256=Hash ($runtime+'\runtime-manifest.json')
 $baseEnv=@{}
 foreach($key in @('SystemRoot','WINDIR','SystemDrive','OS','PATHEXT','ComSpec','COMPUTERNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS','USERNAME','USERDOMAIN')){$value=[Environment]::GetEnvironmentVariable($key);if($value){$baseEnv[$key]=$value}}
 $baseEnv['PATH']=[IO.Path]::GetDirectoryName($node)+';'+[IO.Path]::GetDirectoryName($git)+';'+$env:WINDIR+'\System32;'+$env:WINDIR+';'+$env:WINDIR+'\System32\WindowsPowerShell\v1.0'
 $baseEnv['GIT_CONFIG_NOSYSTEM']='1';$baseEnv['GIT_CONFIG_GLOBAL']='NUL';$baseEnv['GIT_CONFIG_SYSTEM']='NUL';$baseEnv['GIT_TERMINAL_PROMPT']='0'
 $null=New-Item -ItemType Directory -Path ($runRoot+'\no-hooks')
 foreach($id in @('A','B')){
  $clone=$clones[$id];New-Text ($clone+'\.gitignore') "node_modules/`n.namespace-build/`n"
  Git $clone @('init','-b','main') ('git-init-'+$id)
  Git $clone @('config','user.name','Paseo Namespace Lab') ('git-name-'+$id)
  Git $clone @('config','user.email','namespace-lab@getpaseo.invalid') ('git-email-'+$id)
  $fixture=Get-Content -LiteralPath ($clone+'\.paseo-windows-btrfs-fixture.json') -Raw|ConvertFrom-Json;$files=@('.gitignore',$ownerLeaf,'.paseo-windows-btrfs-fixture.json')
  foreach($entry in $fixture.files){$null=Below ($clone+'\'+$entry.relative) $clone;$files+=$entry.relative}
  Git $clone (@('add','--')+$files) ('git-add-'+$id)
  Git $clone @('-c','commit.gpgsign=false','commit','-m','Namespace fixture') ('git-commit-'+$id)
 }
 $report.phase='mapped-daemons';Save
 $pairs=@()
 foreach($id in @('A','B')){
  $daemonHome=$runRoot+'\home-'+$id;$null=New-Item -ItemType Directory -Path $daemonHome;Owner $daemonHome
  $daemonProfile=$daemonHome+'\profile';foreach($directory in @($daemonProfile,($daemonProfile+'\AppData\Roaming'),($daemonProfile+'\AppData\Local'),($daemonProfile+'\Temp'))){$null=New-Item -ItemType Directory -Path $directory -Force}
  $port=if($id -ceq 'A'){$PortA}else{$PortB};$listen='127.0.0.1:'+$port;$endpoint='ws://'+$listen+'/ws';$environment=$baseEnv.Clone()
  foreach($key in @('HOME','USERPROFILE')){$environment[$key]=$daemonProfile};$environment['APPDATA']=$daemonProfile+'\AppData\Roaming';$environment['LOCALAPPDATA']=$daemonProfile+'\AppData\Local';$environment['TEMP']=$daemonProfile+'\Temp';$environment['TMP']=$daemonProfile+'\Temp';$environment['PASEO_HOME']=$daemonHome;$environment['PASEO_LISTEN']=$listen;$environment['PASEO_RELAY_ENABLED']='false';$environment['PASEO_NODE_ENV']='production';$environment['PASEO_WEB_UI_ENABLED']='false';$environment['PASEO_SERVICE_PROXY_ENABLED']='false';$environment['PASEO_VOICE_MODE_ENABLED']='false';$environment['PASEO_DICTATION_ENABLED']='false'
  $providers=[ordered]@{};foreach($name in @('claude','codex','copilot','opencode','pi','omp')){$providers[$name]=@{enabled=$false}}
  New-Json ($daemonHome+'\config.json') ([ordered]@{version=1;daemon=@{listen=$listen;relay=@{enabled=$false};mcp=@{enabled=$false;injectIntoAgents=$false};usage=@{enabled=$false};browserTools=@{enabled=$false}};pluginsEnabled=$false;agents=@{providers=$providers;resumeOnStartup=$false;metadataGeneration=@{providers=@()}};features=@{webUi=@{enabled=$false};dictation=@{enabled=$false};voiceMode=@{enabled=$false}}})
  $config=$runRoot+'\job-'+$id+'.json';New-Json $config ([ordered]@{id=$id;owner=$owner;runId=$RunId;runRoot=$runRoot;source=$source;home=$daemonHome;listen=$listen;endpoint=$endpoint;runtime=$runtime;probe=$probe;output=($runRoot+'\paseo-'+$id+'.json');env=$environment})
  $namespaceReport=$runRoot+'\paseo-'+$id+'.namespace.json'
  $pairs+=Start-Owned $helper @('--source',$source,'--target',$clones[$id],'--report',$namespaceReport,'--timeout-ms','360000','--',$node,'--max-old-space-size=128',($ArtifactDir+'\paseo-orchestrator.mjs'),$config) ('namespace-'+$id) $null
 }
 $timer=[Diagnostics.Stopwatch]::StartNew();while(@($pairs|Where-Object {-not $_.process.HasExited}).Count -and $timer.Elapsed.TotalSeconds -lt 390){if([IO.File]::ReadAllText($source+'\workspace-marker.txt') -cne $sourceBefore.marker){throw 'Outside source observed a mapped clone'};Start-Sleep -Milliseconds 200}
 $proofs=@();$processes=@()
 foreach($item in $pairs){if(-not $item.process.HasExited){$item.forced=$true;$item.process.Kill();[void]$item.process.WaitForExit(15000)};$processes+=Finish-Owned $item}
 foreach($id in @('A','B')){
  $proof=Get-Content -LiteralPath ($runRoot+'\paseo-'+$id+'.json') -Raw|ConvertFrom-Json;$launch=Get-Content -LiteralPath ($runRoot+'\paseo-'+$id+'.namespace.json') -Raw|ConvertFrom-Json
  if($proof.status -cne 'passed' -or $proof.id -cne $id -or $launch.status -cne 'passed' -or -not $launch.processCleanupVerified -or $launch.activeProcessesAfterStop -ne 0){throw 'Paseo proof or mapped job cleanup failed'}
  foreach($relative in @($proof.files.path,$proof.terminalWrite.path)){if(-not (Test-Path -LiteralPath ($clones[$id]+'\'+$relative)) -or (Test-Path -LiteralPath ($source+'\'+$relative)) -or (Test-Path -LiteralPath ($clones[$(if($id -ceq 'A'){'B'}else{'A'})]+'\'+$relative))){throw 'Paseo write crossed a workspace boundary'}}
  $proofs+=$proof
 }
 if($proofs[0].server.serverId -ceq $proofs[1].server.serverId -or $proofs[0].server.pid -eq $proofs[1].server.pid -or $proofs[0].server.home -ceq $proofs[1].server.home -or $proofs[0].canonicalRoot -cne $proofs[1].canonicalRoot){throw 'Expected independent daemons at one canonical project path'}
 $report.processes=$processes;$report.proofs=$proofs;$report.status='passed';$report.phase='complete'
}catch{if($report){$report.status='failed';$report.errors.Add($_.Exception.ToString())}else{throw}}
finally{
 foreach($item in $items){try{if($item.pid -and -not $item.process.HasExited){$item.forced=$true;$item.process.Kill();[void]$item.process.WaitForExit(15000);if($report){$report.status='failed';$report.errors.Add('Forced owned helper stop; inspect job cleanup')}};if(-not $item.closed){if($item.outTask -and $item.errTask){[void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($item.outTask,$item.errTask),5000)};$item.stdout.Dispose();$item.stderr.Dispose()}}catch{if($report){$report.status='failed';$report.errors.Add($_.Exception.Message)}}finally{$item.process.Dispose()}}
 if($report){try{$report.sourceAfter=Source-State;$report.sourceProtected=(($sourceBefore|ConvertTo-Json -Depth 20 -Compress) -ceq ($report.sourceAfter|ConvertTo-Json -Depth 20 -Compress));if(-not $report.sourceProtected){$report.status='failed';$report.errors.Add('Original source state changed')}}catch{$report.status='failed';$report.errors.Add($_.Exception.Message)};$report.finishedAtUtc=[datetime]::UtcNow.ToString('o');Save;[ordered]@{status=$report.status;runId=$RunId;coreRunId=$CoreRunId;sourceProtected=$report.sourceProtected;results=$runRoot}|ConvertTo-Json}
}
if($report -and $report.status -cne 'passed'){exit 1}
