param accountName string
param databaseName string
param containerName string
param appPrincipalId string

resource account 'Microsoft.DocumentDB/databaseAccounts@2026-07-15' existing = {
  name: accountName
}

var dataContributorRoleId = '${account.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'
var containerDataScope = '${account.id}/dbs/${databaseName}/colls/${containerName}'

resource containerGrant 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2026-03-15' = {
  parent: account
  name: guid(containerDataScope, appPrincipalId, dataContributorRoleId)
  properties: {
    roleDefinitionId: dataContributorRoleId
    principalId: appPrincipalId
    scope: containerDataScope
  }
}
