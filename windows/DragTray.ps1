#requires -Version 5.1
# UCLAssets Native WPF Drag-to-Revit / Drag-to-CAD Tray (Zero .exe, Pure .NET 4.8 PresentationFramework)
param(
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$Token
)

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
. (Join-Path $scriptDir 'lib\CatalogStore.ps1')

$script:ApiBase = "http://127.0.0.1:$Port"
$script:Bearer = $Token
$script:LastSig = ''
$script:DragStart = $null
$script:DragPendingItem = $null

function Invoke-TrayApiGet {
    param([string]$Path)
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add('Authorization', "Bearer $script:Bearer")
    try {
        $json = $wc.DownloadString("$script:ApiBase$Path")
        return ConvertFrom-SafeJson $json
    } finally { $wc.Dispose() }
}

function Invoke-TrayApiPost {
    param([string]$Path, $Body)
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add('Authorization', "Bearer $script:Bearer")
    $wc.Headers.Add('Content-Type', 'application/json')
    try {
        $json = ConvertTo-SafeJson $Body
        [void]$wc.UploadString("$script:ApiBase$Path", 'POST', $json)
    } finally { $wc.Dispose() }
}

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="UCLAssets Drag Tray"
        Width="330" Height="460"
        Topmost="True"
        WindowStartupLocation="Manual"
        Left="36" Top="80"
        Background="#161B21" Foreground="#EEF2F6"
        ResizeMode="CanResizeWithGrip">
    <Grid Margin="12">
        <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>

        <StackPanel Grid.Row="0" Margin="0,0,0,10">
            <DockPanel LastChildFill="False">
                <TextBlock Text="Drag-to-Revit / CAD Tray" FontSize="14" FontWeight="Bold" Foreground="#EEF2F6" DockPanel.Dock="Left"/>
                <Button Name="BtnClear" Content="Clear" Padding="8,2" Background="#242D37" Foreground="#A2AEBC" BorderThickness="0" DockPanel.Dock="Right"/>
            </DockPanel>
            <TextBlock Text="Drag any card below directly into Revit, AutoCAD, Rhino, or Explorer." FontSize="11" Foreground="#A2AEBC" TextWrapping="Wrap" Margin="0,4,0,0"/>
        </StackPanel>

        <Grid Grid.Row="1">
            <ListBox Name="ItemList" Background="#11151A" BorderBrush="#2A3441" BorderThickness="1" HorizontalContentAlignment="Stretch" ScrollViewer.HorizontalScrollBarVisibility="Disabled">
                <ListBox.ItemContainerStyle>
                    <Style TargetType="ListBoxItem">
                        <Setter Property="Padding" Value="6"/>
                        <Setter Property="Margin" Value="2"/>
                        <Setter Property="Background" Value="#1D242C"/>
                        <Setter Property="Foreground" Value="#EEF2F6"/>
                    </Style>
                </ListBox.ItemContainerStyle>
            </ListBox>
            <TextBlock Name="EmptyHint" Text="No files pinned yet. Select files in UCLAssets and click Drag Tray, or right-click -&gt; Send to Drag Tray." FontSize="11" Foreground="#7E8C9B" TextAlignment="Center" TextWrapping="Wrap" VerticalAlignment="Center" HorizontalAlignment="Center" Margin="18" IsHitTestVisible="False" Visibility="Collapsed"/>
        </Grid>

        <Border Name="DropInZone" Grid.Row="2" AllowDrop="True" Margin="0,10,0,8" Padding="10" CornerRadius="6" Background="#11151A" BorderBrush="#2774AE" BorderThickness="1">
            <TextBlock Text="Tip: Drop files here to copy real UNC paths to Clipboard" FontSize="11" Foreground="#A2AEBC" TextAlignment="Center" TextWrapping="Wrap"/>
        </Border>

        <Button Name="BtnDragAll" Grid.Row="3" Content="Drag All Pinned Files Out" Height="32" Background="#2774AE" Foreground="#FFFFFF" FontWeight="SemiBold" BorderThickness="0"/>
    </Grid>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader($xaml)
$window = [Windows.Markup.XamlReader]::Load($reader)
$itemList = $window.FindName('ItemList')
$emptyHint = $window.FindName('EmptyHint')
$btnClear = $window.FindName('BtnClear')
$btnDragAll = $window.FindName('BtnDragAll')
$dropInZone = $window.FindName('DropInZone')
$script:LastSig = $null

$refreshItems = {
    try {
        $res = Invoke-TrayApiGet '/api/drag-tray/items'
        $items = @($res['items'])
        $emptyHint.Visibility = if ($items.Count -eq 0) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        $sig = ($items | ForEach-Object { $_['id'] }) -join ','
        if ($null -ne $script:LastSig -and $sig -eq $script:LastSig) { return }
        $script:LastSig = $sig
        $itemList.Items.Clear()
        foreach ($it in $items) {
            $sp = New-Object System.Windows.Controls.StackPanel
            $sp.Tag = $it
            $title = New-Object System.Windows.Controls.TextBlock
            $title.Text = "$($it['displayName']).$($it['fileExtension'])"
            $title.FontWeight = 'SemiBold'
            $title.FontSize = 12
            $title.Foreground = [System.Windows.Media.Brushes]::White
            $pathTb = New-Object System.Windows.Controls.TextBlock
            $pathTb.Text = [string]$it['filePath']
            $pathTb.FontSize = 10
            $pathTb.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromRgb(162, 174, 188))
            $pathTb.TextTrimming = 'CharacterEllipsis'
            [void]$sp.Children.Add($title)
            [void]$sp.Children.Add($pathTb)
            [void]$itemList.Items.Add($sp)
        }
    } catch {}
}

$itemList.Add_PreviewMouseLeftButtonDown({
    param($s, $e)
    $script:DragStart = $e.GetPosition($null)
    $dep = $e.OriginalSource
    while ($null -ne $dep -and -not ($dep -is [System.Windows.Controls.ListBoxItem])) {
        $dep = [System.Windows.Media.VisualTreeHelper]::GetParent($dep)
    }
    if ($dep -is [System.Windows.Controls.ListBoxItem]) {
        $script:DragPendingItem = $dep.Content.Tag
    } else {
        $script:DragPendingItem = $null
    }
})

$itemList.Add_PreviewMouseMove({
    param($s, $e)
    if ($e.LeftButton -ne [System.Windows.Input.MouseButtonState]::Pressed -or $null -eq $script:DragPendingItem -or $null -eq $script:DragStart) { return }
    $pos = $e.GetPosition($null)
    $diff = $script:DragStart - $pos
    if ([Math]::Abs($diff.X) -gt 5 -or [Math]::Abs($diff.Y) -gt 5) {
        $fp = [string]$script:DragPendingItem['filePath']
        $script:DragPendingItem = $null
        if ([System.IO.File]::Exists($fp)) {
            $sc = New-Object System.Collections.Specialized.StringCollection
            [void]$sc.Add($fp)
            $do = New-Object System.Windows.DataObject
            $do.SetFileDropList($sc)
            [void][System.Windows.DragDrop]::DoDragDrop($itemList, $do, [System.Windows.DragDropEffects]::Copy)
        }
    }
})

$btnDragAll.Add_PreviewMouseLeftButtonDown({
    param($s, $e)
    $script:DragStart = $e.GetPosition($null)
})

$btnDragAll.Add_PreviewMouseMove({
    param($s, $e)
    if ($e.LeftButton -ne [System.Windows.Input.MouseButtonState]::Pressed -or $null -eq $script:DragStart) { return }
    $pos = $e.GetPosition($null)
    $diff = $script:DragStart - $pos
    if ([Math]::Abs($diff.X) -gt 4 -or [Math]::Abs($diff.Y) -gt 4) {
        $sc = New-Object System.Collections.Specialized.StringCollection
        foreach ($li in $itemList.Items) {
            $fp = [string]$li.Tag['filePath']
            if ([System.IO.File]::Exists($fp)) { [void]$sc.Add($fp) }
        }
        $script:DragStart = $null
        if ($sc.Count -gt 0) {
            $do = New-Object System.Windows.DataObject
            $do.SetFileDropList($sc)
            [void][System.Windows.DragDrop]::DoDragDrop($btnDragAll, $do, [System.Windows.DragDropEffects]::Copy)
        }
    }
})

$btnClear.Add_Click({
    try { Invoke-TrayApiPost '/api/drag-tray/items' @{ itemIds = @(); mode = 'replace' }; & $refreshItems } catch {}
})

$dropInZone.Add_Drop({
    param($s, $e)
    if ($e.Data.GetDataPresent([System.Windows.DataFormats]::FileDrop)) {
        $files = [string[]]$e.Data.GetData([System.Windows.DataFormats]::FileDrop)
        if ($files.Count -gt 0) {
            [System.Windows.Clipboard]::SetText(($files -join "`r`n"))
            [System.Windows.MessageBox]::Show("Copied $($files.Count) full path(s) to clipboard for indexing:`r`n$($files -join "`r`n")", 'UCLAssets Drag Tray') | Out-Null
        }
    }
})

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(1500)
$timer.Add_Tick($refreshItems)
$timer.Start()

& $refreshItems
[void]$window.ShowDialog()
