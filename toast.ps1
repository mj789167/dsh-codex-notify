param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Body,
  [string]$AppId = 'electron.app.DeepSeek Harness',
  [switch]$Test
)

$ErrorActionPreference = 'Stop'
$titleXml = [System.Security.SecurityElement]::Escape($Title)
$bodyXml = [System.Security.SecurityElement]::Escape($Body)
$xmlText = "<toast activationType=`"protocol`" launch=`"dsh://open`"><visual><binding template=`"ToastGeneric`"><text>$titleXml</text><text>$bodyXml</text></binding></visual><audio src=`"ms-winsoundevent:Notification.Default`" /></toast>"

# Unpackaged desktop apps need an AppUserModelId registration before Windows
# will accept a toast. The DSH shortcut already carries this id; the registry
# entry is the missing half on current installations.
$regPath = "HKCU:\Software\Classes\AppUserModelId\$AppId"
if (-not (Test-Path $regPath)) {
  New-Item -Path $regPath -Force | Out-Null
  Set-ItemProperty -Path $regPath -Name DisplayName -Value 'DeepSeek Harness'
  $iconPath = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\icon.png'
  if (Test-Path $iconPath) {
    Set-ItemProperty -Path $regPath -Name IconUri -Value $iconPath
  }
}

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null

  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($xmlText)
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId)
  $setting = $notifier.Setting.ToString()
  if ($Test) {
    Write-Output "ok:$setting"
    return
  }
  if ($setting -ne 'Enabled') {
    throw "Windows notification setting is $setting"
  }
  $toast = New-Object -TypeName Windows.UI.Notifications.ToastNotification -ArgumentList $xml
  $notifier.Show($toast)
  Write-Output 'toast'
} catch {
  # WinRT toasts can be unavailable on stripped-down Windows images. Keep a
  # tray balloon fallback so the plugin still produces a visible notification.
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  $icon = New-Object System.Windows.Forms.NotifyIcon
  $icon.Icon = [System.Drawing.SystemIcons]::Information
  $icon.BalloonTipTitle = $Title
  $icon.BalloonTipText = $Body
  $icon.Visible = $true
  $icon.ShowBalloonTip(6000)
  Start-Sleep -Seconds 7
  $icon.Dispose()
  Write-Output 'balloon'
}
