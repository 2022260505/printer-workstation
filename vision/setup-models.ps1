param(
    [string]$DataDirectory = (Join-Path $env:APPDATA 'Lab Manager/vision'),
    [ValidateRange(-1, 99)][int]$Camera = -1
)

$ErrorActionPreference = 'Stop'
$models = Join-Path $DataDirectory 'models'
New-Item -ItemType Directory -Path $models -Force | Out-Null
$assets = @(
    @{
        Name = 'yolox_nano.onnx'
        Url = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx'
        Hash = 'C789161ED43C8269FCD4E67C67EEEB4E80C622DA2EB296A20BC6007BD18A0B7D'
    },
    @{
        Name = 'face_detection_yunet_2023mar.onnx'
        Url = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx'
        Hash = '8F2383E4DD3CFBB4553EA8718107FC0423210DC964F9F4280604804ED2552FA4'
    },
    @{
        Name = 'face_recognition_sface_2021dec.onnx'
        Url = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx'
        Hash = '0BA9FBFA01B5270C96627C4EF784DA859931E02F04419C829E83484087C34E79'
    }
)

foreach ($asset in $assets) {
    $path = Join-Path $models $asset.Name
    if ((Test-Path -LiteralPath $path) -and (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $asset.Hash) { continue }
    $temporary = "$path.$([guid]::NewGuid()).tmp"
    try {
        curl.exe --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 100 $asset.Url -o $temporary
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $asset.Hash) {
            throw "Unable to verify $($asset.Name)"
        }
        Move-Item -LiteralPath $temporary -Destination $path -Force
    } finally {
        Remove-Item -LiteralPath $temporary -ErrorAction SilentlyContinue
    }
}

if ($Camera -ge 0) {
    Set-Content -LiteralPath (Join-Path $DataDirectory 'camera-index.txt') -Value $Camera -Encoding ascii
}
Write-Output 'YOLOX, YuNet, and SFace models verified.'
