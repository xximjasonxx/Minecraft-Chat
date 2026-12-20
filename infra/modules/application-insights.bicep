param name string
param location string
param tags object
param workspaceId string

// Provisioned only; no instrumentation endpoint, connection string, or key is wired to the app.
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: name
  location: location
  tags: tags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspaceId
    DisableLocalAuth: true
  }
}
