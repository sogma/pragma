$ErrorActionPreference = 'Stop'
$env:AZURE_SIGNING_PUBLISHER_NAME = 'Example, LLC'
$verify = Join-Path $PSScriptRoot '../../scripts/windows-signing.ps1'

function Invoke-ArtifactSigning {
    throw 'Draft verification must never sign the download'
}

function Get-AuthenticodeSignature {
    param($LiteralPath)

    $subject = switch ($LiteralPath) {
        'other.exe' { 'CN=Other, O="Example, LLC", C=US' }
        'no-cn.exe' { 'O="Example, LLC", C=US' }
        default { 'CN="Example, LLC", O=Example, C=US' }
    }
    return @{
        Status = if ($LiteralPath -eq 'unsigned.exe') { 'NotSigned' } else { 'Valid' }
        SignatureType = if ($LiteralPath -eq 'catalog.exe') { 'Catalog' } else { 'Authenticode' }
        TimeStamperCertificate = if ($LiteralPath -ne 'untimed.exe') { 'timestamp' }
        SignerCertificate = @{
            SubjectName = [System.Security.Cryptography.X509Certificates.X500DistinguishedName]::new($subject)
        }
    }
}

& $verify -Path 'Pragma Setup.exe'

function Assert-RefusedInstaller($File, $Reason) {
    try {
        & $verify -Path $File
    } catch {
        if ($_.Exception.Message.StartsWith($Reason)) { return }
        throw
    }
    throw "Unexpectedly accepted $File"
}

Assert-RefusedInstaller 'unsigned.exe' 'Invalid Authenticode signature'
Assert-RefusedInstaller 'catalog.exe' 'Invalid Authenticode signature'
Assert-RefusedInstaller 'untimed.exe' 'Missing timestamp'
Assert-RefusedInstaller 'other.exe' 'Unexpected publisher'
Assert-RefusedInstaller 'no-cn.exe' 'Unexpected publisher'
