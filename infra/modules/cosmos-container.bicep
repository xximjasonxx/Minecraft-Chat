param accountName string
param databaseName string
param containerName string
param accountLocation string
param tags object

resource account 'Microsoft.DocumentDB/databaseAccounts@2026-07-15' existing = {
  name: accountName
}

resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2026-03-15' existing = {
  parent: account
  name: databaseName
}

resource container 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2026-03-15' = {
  parent: database
  name: containerName
  location: accountLocation
  tags: tags
  properties: {
    resource: {
      id: containerName
      defaultTtl: 604800
      partitionKey: {
        kind: 'Hash'
        paths: [
          '/ownerId'
        ]
        version: 2
      }
    }
    options: {}
  }
}

output containerName string = container.name
