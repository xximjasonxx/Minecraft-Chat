param vaultName string
param deviceSecretName string
param appPrincipalId string
param grantDeviceSecret bool
param deployerObjectId string

var secretsUserRoleId = subscriptionResourceId(
  'Microsoft.Authorization/roleDefinitions',
  '4633458b-17de-408a-b874-0445c86b69e6'
)
var secretsOfficerRoleId = subscriptionResourceId(
  'Microsoft.Authorization/roleDefinitions',
  'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
)

resource vault 'Microsoft.KeyVault/vaults@2026-05-15' existing = {
  name: vaultName
}

var vaultProtected = vault.properties.?enablePurgeProtection == true && vault.properties.?enableRbacAuthorization == true

// This symbolic reference constructs a scope. It does not fetch the secret or its value.
resource deviceSecret 'Microsoft.KeyVault/vaults/secrets@2026-05-15' existing = {
  parent: vault
  name: deviceSecretName
}

resource appSecretGrant 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (grantDeviceSecret) {
  scope: deviceSecret
  name: guid(deviceSecret.id, appPrincipalId, secretsUserRoleId)
  properties: {
    roleDefinitionId: secretsUserRoleId
    principalId: vaultProtected ? appPrincipalId : fail('Refusing access to an unprotected staging vault.')
    principalType: 'ServicePrincipal'
  }
}

resource temporarySecretsOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(deployerObjectId)) {
  scope: vault
  name: guid(vault.id, deployerObjectId, secretsOfficerRoleId, 'blocktalk-temporary-secret-seeding')
  properties: {
    roleDefinitionId: secretsOfficerRoleId
    principalId: vaultProtected ? deployerObjectId : fail('Refusing access to an unprotected staging vault.')
    principalType: 'User'
  }
}

output temporarySecretsOfficerAssignmentId string? = empty(deployerObjectId) ? null : temporarySecretsOfficer.id
