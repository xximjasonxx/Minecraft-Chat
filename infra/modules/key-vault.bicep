param name string
param location string
param tags object

// Foundation only. Before seeding, the operator must protect the empty vault against purge
// and verify the resulting state. Subsequent stages use the vault as an existing resource.
// The Key Vault service supports TLS 1.2 and 1.3; this API has no per-vault minimum TLS field.
resource vault 'Microsoft.KeyVault/vaults@2026-05-15' = {
  name: name
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    publicNetworkAccess: 'Enabled'
  }
}
