param name string
param location string
param tags object

resource pullIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: name
  location: location
  tags: tags
}

output id string = pullIdentity.id
output principalId string = pullIdentity.properties.principalId
