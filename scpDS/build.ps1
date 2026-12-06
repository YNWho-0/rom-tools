# Builds scpDS.nds in Docker (no local SDK install needed).
#   .\build.ps1          build (first run also builds the builder image and the patched DSWiFi)
#   .\build.ps1 clean    clean
#   .\build.ps1 stock    build against the unmodified DSWiFi
param([string]$Target = "")

# BlocksDS + zlib, see docker/Dockerfile
$image = "scpds-builder"
$mount = "${PSScriptRoot}:/work"

docker image inspect $image *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Building the $image Docker image (once)..."
    docker build -t $image "$PSScriptRoot\docker"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Target -eq "clean") {
    docker run --rm -v $mount -w /work $image make clean
    exit $LASTEXITCODE
}

if ($Target -eq "stock") {
    docker run --rm -v $mount -w /work $image make STOCK_DSWIFI=1
} else {
    # Patched DSWiFi (faster uploads); rebuilt only when the patch changes.
    docker run --rm -v $mount -w /work $image bash tools/build_dswifi.sh
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    docker run --rm -v $mount -w /work $image make
}
if ($LASTEXITCODE -eq 0) {
    Write-Host "Built: $PSScriptRoot\scpDS.nds"
}
exit $LASTEXITCODE
