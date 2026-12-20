param accountName string
param roleName string
param appPrincipalId string

resource account 'Microsoft.CognitiveServices/accounts@2026-11-01' existing = {
  name: accountName
}

resource chatRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, account.id, roleName)
  properties: {
    roleName: roleName
    description: 'Invoke Azure OpenAI Chat Completions only. No control-plane or other inference permissions.'
    type: 'CustomRole'
    assignableScopes: [
      resourceGroup().id
    ]
    permissions: [
      {
        actions: []
        notActions: []
        dataActions: [
          'Microsoft.CognitiveServices/accounts/OpenAI/deployments/chat/completions/action'
        ]
        notDataActions: []
      }
    ]
  }
}

resource chatGrant 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: account
  name: guid(account.id, appPrincipalId, chatRole.id)
  properties: {
    roleDefinitionId: chatRole.id
    principalId: appPrincipalId
    principalType: 'ServicePrincipal'
  }
}
