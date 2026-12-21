param accountName string
param containerName string
param appPrincipalId string
param publisherPrincipalId string

var readerRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1')
var contributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')

resource container 'Microsoft.Storage/storageAccounts/blobServices/containers@2026-09-01' existing = {
  name: '${accountName}/default/${containerName}'
}

resource appReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: container
  name: guid(container.id, appPrincipalId, readerRoleId)
  properties: {
    roleDefinitionId: readerRoleId
    principalId: appPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource publisherContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(publisherPrincipalId)) {
  scope: container
  name: guid(container.id, publisherPrincipalId, contributorRoleId)
  properties: {
    roleDefinitionId: contributorRoleId
    principalId: publisherPrincipalId
    principalType: 'ServicePrincipal'
  }
}
