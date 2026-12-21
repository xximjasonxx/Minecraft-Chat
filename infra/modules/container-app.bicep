param name string
param location string
param tags object
param environmentId string
param pullIdentityId string
param registryLoginServer string
param rolloutStage 'bootstrap' | 'privateSmoke' | 'public'
param revisionSuffix string = ''
param image string
param deviceSecretUri string
param cosmosEndpoint string
param cosmosDatabase string
param cosmosContainer string
param foundryEndpoint string
param foundryDeployment string
param updateBlobEndpoint string
param updateBlobContainer string
param minimumSupportedClientVersion string

var isPlaceholder = rolloutStage == 'bootstrap'
var enablePublicIngress = rolloutStage == 'public'
var port = 4174
var healthProbe = {
  path: '/api/health'
  port: port
  scheme: 'HTTP'
}

var runtimeSettings = {
  APP_MODE: 'azure'
  NODE_ENV: 'production'
  AUTH_METHOD: 'device'
  AUTH_DEVICE_SECRET_URI: deviceSecretUri
  MODRINTH_ENABLED: 'false'
  PORT: string(port)
  GAME_VERSION: '1.21.1'
  MOD_LOADER: 'fabric'
  AZURE_RESOURCE_GROUP: resourceGroup().name
  COSMOS_ENDPOINT: cosmosEndpoint
  COSMOS_DATABASE: cosmosDatabase
  COSMOS_CONTAINER: cosmosContainer
  FOUNDRY_ENDPOINT: foundryEndpoint
  FOUNDRY_DEPLOYMENT: foundryDeployment
  ...(!empty(updateBlobEndpoint)
    ? {
        UPDATE_BLOB_ENDPOINT: updateBlobEndpoint
        UPDATE_BLOB_CONTAINER: updateBlobContainer
      }
    : {})
  ...(!empty(minimumSupportedClientVersion)
    ? {
        MIN_SUPPORTED_CLIENT_VERSION: minimumSupportedClientVersion
      }
    : {})
}

resource app 'Microsoft.App/containerApps@2026-07-01' = {
  name: name
  location: location
  tags: tags
  identity: {
    type: 'SystemAssigned, UserAssigned'
    userAssignedIdentities: {
      '${pullIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      identitySettings: [
        {
          identity: 'system'
          lifecycle: isPlaceholder ? 'None' : 'Main'
        }
        {
          identity: pullIdentityId
          lifecycle: 'None'
        }
      ]
      registries: isPlaceholder
        ? []
        : [
            {
              server: registryLoginServer
              identity: pullIdentityId
            }
          ]
      secrets: []
      // For ACA ARM, leaving this property out disables ingress, including on update.
      ...(enablePublicIngress
        ? {
            ingress: {
              external: true
              allowInsecure: false
              targetPort: port
              transport: 'auto'
              traffic: [
                {
                  latestRevision: true
                  weight: 100
                }
              ]
            }
          }
        : {})
    }
    template: {
      ...(!empty(revisionSuffix) ? { revisionSuffix: revisionSuffix } : {})
      containers: [
        {
          name: 'blocktalk'
          image: image
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: isPlaceholder
            ? []
            : map(items(runtimeSettings), setting => {
                name: setting.key
                value: setting.value
              })
          probes: isPlaceholder
            ? []
            : [
                {
                  type: 'Liveness'
                  httpGet: healthProbe
                  periodSeconds: 10
                }
                {
                  type: 'Readiness'
                  httpGet: healthProbe
                  periodSeconds: 5
                }
                {
                  type: 'Startup'
                  httpGet: healthProbe
                  periodSeconds: 2
                  failureThreshold: 30
                }
              ]
        }
      ]
      scale: {
        minReplicas: rolloutStage == 'privateSmoke' ? 1 : 0
        maxReplicas: 1
        pollingInterval: 30
        cooldownPeriod: 300
      }
    }
  }
}

output id string = app.id
output principalId string = app.identity.principalId
output publicFqdn string? = enablePublicIngress ? app.properties.configuration.?ingress.?fqdn : null
