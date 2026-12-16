param(
    [Parameter(Mandatory)][string]$Path,
    [switch]$Sign
)

$ErrorActionPreference = 'Stop'
$publisher = $env:AZURE_SIGNING_PUBLISHER_NAME
if ([string]::IsNullOrWhiteSpace($publisher)) {
    throw 'Missing signing variable AZURE_SIGNING_PUBLISHER_NAME'
}

if ($Sign) {
    $options = @{
        Endpoint = $env:AZURE_SIGNING_ENDPOINT
        CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT_NAME
        CertificateProfileName = $env:AZURE_SIGNING_CERTIFICATE_PROFILE
        Files = $Path
        FileDigest = 'SHA256'
        TimestampRfc3161 = 'http://timestamp.acs.microsoft.com'
        TimestampDigest = 'SHA256'
        ExcludeManagedIdentityCredential = $true
    }
    Invoke-ArtifactSigning @options
}

$signature = Get-AuthenticodeSignature -LiteralPath $Path
if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
    throw "Invalid Authenticode signature on $Path ($($signature.StatusMessage))"
}
if (!$signature.TimeStamperCertificate) {
    throw "Missing timestamp on $Path"
}
# Match the certificate CN that the updater checks. A display name can
# fall back to a different subject field when the CN is absent.
$commonNames = @(
    foreach ($rdn in $signature.SignerCertificate.SubjectName.EnumerateRelativeDistinguishedNames()) {
        if ($rdn.GetSingleElementType().Value -eq '2.5.4.3') { $rdn.GetSingleElementValue() }
    }
)
if ($commonNames.Count -ne 1 -or $commonNames[0] -cne $publisher) {
    throw "Unexpected publisher on $Path (expected '$publisher', got '$commonNames')"
}
Write-Host "Verified $Path signed by $publisher"
