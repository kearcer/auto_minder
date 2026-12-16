param(
    [string]$AndroidSdk = "E:\Android\android-sdk",
    [string]$BuildToolsVersion = "30.0.2",
    [string]$PlatformVersion = "android-30"
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$BuildDir = Join-Path $Root "build"
$DistDir = Join-Path $Root "dist"
$KeystoreDir = Join-Path $Root "keystore"
$KeystorePath = Join-Path $KeystoreDir "auto-minder.jks"

$BuildTools = Join-Path $AndroidSdk "build-tools\$BuildToolsVersion"
$AndroidJar = Join-Path $AndroidSdk "platforms\$PlatformVersion\android.jar"
$Aapt2 = Join-Path $BuildTools "aapt2.exe"
$Dx = Join-Path $BuildTools "dx.bat"
$ZipAlign = Join-Path $BuildTools "zipalign.exe"
$ApkSigner = Join-Path $BuildTools "apksigner.bat"

foreach ($p in @($AndroidJar, $Aapt2, $Dx, $ZipAlign, $ApkSigner)) {
    if (-not (Test-Path $p)) {
        throw "Required Android build tool not found: $p"
    }
}

if (Test-Path $BuildDir) { Remove-Item $BuildDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$BuildDir\gen", "$BuildDir\classes", "$BuildDir\dex", $DistDir, $KeystoreDir | Out-Null

Write-Host "[1/6] Compiling Android resources with aapt2..."
& $Aapt2 compile --dir "$Root\res" -o "$BuildDir\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "[2/6] Linking resources and packaging full HD card assets..."
& $Aapt2 link `
    -I $AndroidJar `
    --manifest "$Root\AndroidManifest.xml" `
    -A "$Root\assets" `
    -0 .webp `
    -0 .jpg `
    --java "$BuildDir\gen" `
    -o "$BuildDir\unsigned.apk" `
    "$BuildDir\res.zip" `
    --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "[3/6] Compiling Java sources..."
$JavaFiles = @(Get-ChildItem "$Root\src" -Filter "*.java" -Recurse | Select-Object -ExpandProperty FullName) +
             @(Get-ChildItem "$BuildDir\gen" -Filter "*.java" -Recurse | Select-Object -ExpandProperty FullName)
& javac -source 8 -target 8 -encoding UTF-8 -Xlint:-options -classpath $AndroidJar -d "$BuildDir\classes" @JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "[4/6] Converting .class bytecode to Android DEX (dx)..."
& $Dx --dex --min-sdk-version=24 --output="$BuildDir\dex\classes.dex" "$BuildDir\classes"
if ($LASTEXITCODE -ne 0) { throw "dx failed" }

Write-Host "[5/6] Adding classes.dex and aligning APK..."
python -c "import zipfile
with zipfile.ZipFile(r'$BuildDir\unsigned.apk', 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(r'$BuildDir\dex\classes.dex', 'classes.dex')
"
if ($LASTEXITCODE -ne 0) { throw "Adding classes.dex failed" }

& $ZipAlign -f -p 4 "$BuildDir\unsigned.apk" "$BuildDir\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "[6/6] Signing APK..."
if (-not (Test-Path $KeystorePath)) {
    & keytool -genkeypair -v `
        -keystore $KeystorePath `
        -alias autominder `
        -keyalg RSA `
        -keysize 2048 `
        -validity 10000 `
        -storepass autominder2026 `
        -keypass autominder2026 `
        -dname "CN=AutoMinder, OU=Personal, O=Kearcer, L=CN, ST=CN, C=CN"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

$OutApk = Join-Path $DistDir "auto-minder.apk"
& $ApkSigner sign `
    --ks $KeystorePath `
    --ks-key-alias autominder `
    --ks-pass pass:autominder2026 `
    --key-pass pass:autominder2026 `
    --out $OutApk `
    "$BuildDir\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

Write-Host "[VERIFY] Verifying APK signature..."
& $ApkSigner verify --print-certs $OutApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

$SizeMB = [math]::Round((Get-Item $OutApk).Length / 1MB, 2)
Write-Host ""
Write-Host "=== BUILD SUCCEEDED ==="
Write-Host "APK: $OutApk ($SizeMB MB)"
