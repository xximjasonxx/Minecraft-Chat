param name string
param location string
param tags object

resource workspace 'Microsoft.OperationalInsights/workspaces@2026-03-01' = {
  name: name
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    features: {
      disableLocalAuth: true
    }
    workspaceCapping: {
      // Ingestion cap, not a budget or a guarantee against overage.
      dailyQuotaGb: 1
    }
  }
}

output id string = workspace.id
