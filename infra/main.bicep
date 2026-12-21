targetScope = 'subscription'

@description('Environment tag from the approved plan.')
param environmentName string

@description('Approved staging resource region. This does not move shared services.')
param location string

param sessionId string
param deployedBy string

@description('ISO 8601 timestamp captured at scaffold time; reuse on redeployment.')
param createdAt string

@description('Existing application resource group. This deployment does not create or tag it.')
@allowed(['rg-minecraft-chat-app'])
param appResourceGroupName string

@description('Existing resource group for the approved Foundry account.')
@allowed(['rg-shared-services'])
param sharedResourceGroupName string

param environmentResourceName string
param containerAppName string
@description('Explicit Container App revision suffix. Use a new unique suffix whenever the revision template changes.')
param appRevisionSuffix string = ''
param registryName string
param registryPullIdentityName string
@allowed(['kv-blocktalk-stg-6170'])
param vaultName string
@allowed(['blocktalk-device-key'])
param deviceSecretName string = 'blocktalk-device-key'
param workspaceName string
param applicationInsightsName string
@allowed(['cosmos-minecraft-cus-mx01'])
param cosmosAccountName string
@allowed(['minecraft-helper'])
param cosmosDatabaseName string
@allowed(['blocktalk-staging'])
param cosmosContainerName string
@allowed(['foundry-shared-services'])
param foundryAccountName string
@allowed(['gpt-5.5-deployment'])
param foundryDeploymentName string
param foundryRoleName string

@description('Bootstrap uses a closed placeholder. privateSmoke runs one real replica without ingress. public is explicit approval to expose the same ready digest over HTTPS.')
param rolloutStage 'bootstrap' | 'privateSmoke' | 'public' = 'bootstrap'

@description('Digest only: lowercase sha256: followed by 64 lowercase hexadecimal digits. Leave empty for bootstrap. The registry and blocktalk repository are not taken from this input.')
@maxLength(71)
param containerImage string = ''

@description('Required after foundation: enable irreversible purge protection on the exact empty staging vault, verify by ARM readback, then set true for all subsequent runs. True suppresses further vault PUTs.')
param vaultPurgeProtectionVerified bool = false

@description('Set true only after seeding and verifying the named device secret outside ARM. Allows the runtime grant on that secret, and is required to use the real image.')
param deviceSecretReady bool = false

@description('Optional operator object ID for temporary Secrets Officer at the verified staging vault only. After seeding, remove the exact returned role assignment; clearing this parameter does not revoke it.')
param deployerObjectId string = ''

@description('Opt in to provisioning the private update container. Disabling later does not delete resources or revoke role assignments in incremental deployments.')
param enableUpdateStorage bool = false
@description('Globally unique new Storage account name; required when update storage is enabled.')
param updateStorageAccountName string = ''
param updateBlobContainerName string = 'app-versions'
@description('Optional object ID of the GitHub OIDC service principal, not its application/client ID. Clearing it does not revoke an existing assignment.')
param updatePublisherPrincipalId string = ''
@description('Opt in separately after the app supports update delivery and Blob Data Reader access is effective.')
param configureUpdateAppSettings bool = false
@description('Optional minimum client version. Leave empty until updater-enabled clients are installed; enabling it rejects clients without a version header.')
param minimumSupportedClientVersion string = ''

var tags = {
  'app-onboard-skill': 'true'
  'app-onboard-session-id': sessionId
  'created-at': createdAt
  environment: environmentName
  'deployed-by': deployedBy
}

var isPlaceholder = rolloutStage == 'bootstrap'
var isPublic = rolloutStage == 'public'
var hexPart = skip(containerImage, 7)
var hexOnly = empty(filter(range(0, length(hexPart)), i => !contains('0123456789abcdef', substring(hexPart, i, 1))))
var canonicalDigest = length(containerImage) == 71 && take(containerImage, 7) == 'sha256:' && hexOnly

var approvedDigest = isPlaceholder
  ? (empty(containerImage) ? '' : fail('Bootstrap requires an empty containerImage.'))
  : (canonicalDigest ? containerImage : fail('containerImage must be a canonical lowercase sha256 digest.'))

var grantDeviceSecret = !vaultPurgeProtectionVerified && (deviceSecretReady || !isPlaceholder)
  ? fail('Enable and verify purge protection on the empty staging vault before secret provisioning or real image rollout.')
  : (!isPlaceholder && !deviceSecretReady
      ? fail('Seed and verify the named device secret before deploying the real image.')
      : deviceSecretReady)

var temporaryOperator = empty(deployerObjectId) || (isPlaceholder && vaultPurgeProtectionVerified && !deviceSecretReady)
  ? deployerObjectId
  : fail('A temporary operator is allowed only in bootstrap, after purge protection verification and before secret-ready.')

var updateStorageName = enableUpdateStorage
  ? (empty(updateStorageAccountName) ? fail('updateStorageAccountName is required when update storage is enabled.') : updateStorageAccountName)
  : updateStorageAccountName
var minimumVersionParts = split(minimumSupportedClientVersion, '.')
var minimumVersionValid = length(minimumSupportedClientVersion) <= 128 && length(minimumVersionParts) == 3 && empty(filter(
  minimumVersionParts,
  part => empty(part) || (length(part) > 1 && startsWith(part, '0')) || !empty(filter(
    range(0, length(part)),
    i => !contains('0123456789', substring(part, i, 1))
  ))
))
var updateSettingsEnabled = configureUpdateAppSettings
  ? (enableUpdateStorage && (empty(minimumSupportedClientVersion) || minimumVersionValid)
      ? true
      : fail('Update app settings require update storage and an optional canonical numeric minimumSupportedClientVersion.'))
  : false

resource appGroup 'Microsoft.Resources/resourceGroups@2025-04-01' existing = {
  name: appResourceGroupName
}

resource sharedGroup 'Microsoft.Resources/resourceGroups@2025-04-01' existing = {
  name: sharedResourceGroupName
}

resource vault 'Microsoft.KeyVault/vaults@2026-05-15' existing = {
  scope: appGroup
  name: vaultName
}

resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2026-07-15' existing = {
  scope: appGroup
  name: cosmosAccountName
}

module workspace './modules/log-analytics.bicep' = {
  scope: appGroup
  params: {
    name: workspaceName
    location: location
    tags: tags
  }
}

module applicationInsights './modules/application-insights.bicep' = {
  scope: appGroup
  params: {
    name: applicationInsightsName
    location: location
    tags: tags
    workspaceId: workspace.outputs.id
  }
}

module environment './modules/container-apps-environment.bicep' = {
  scope: appGroup
  params: {
    name: environmentResourceName
    location: location
    tags: tags
    workspaceId: workspace.outputs.id
  }
}

module pullIdentity './modules/registry-pull-identity.bicep' = {
  scope: appGroup
  params: {
    name: registryPullIdentityName
    location: location
    tags: tags
  }
}

module registry './modules/registry.bicep' = {
  scope: appGroup
  params: {
    name: registryName
    location: location
    tags: tags
    pullPrincipalId: pullIdentity.outputs.principalId
  }
}

module keyVault './modules/key-vault.bicep' = if (!vaultPurgeProtectionVerified) {
  scope: appGroup
  params: {
    name: vaultName
    location: location
    tags: tags
  }
}

module cosmos './modules/cosmos-container.bicep' = {
  scope: appGroup
  params: {
    accountName: cosmosAccountName
    databaseName: cosmosDatabaseName
    containerName: cosmosContainerName
    accountLocation: cosmosAccount.location
    tags: tags
  }
}

module updateStorage './modules/update-storage.bicep' = if (enableUpdateStorage) {
  scope: appGroup
  params: {
    name: updateStorageName
    containerName: updateBlobContainerName
    location: location
    tags: tags
  }
}

var desiredImage = isPlaceholder
  ? (empty(approvedDigest) ? 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest' : approvedDigest)
  : '${registry.outputs.loginServer}/blocktalk@${approvedDigest}'

module publicIngressCheck './modules/public-ingress-check.bicep' = if (isPublic) {
  scope: appGroup
  params: {
    appName: containerAppName
    expectedImage: desiredImage
  }
}

module app './modules/container-app.bicep' = {
  scope: appGroup
  dependsOn: [
    keyVault
  ]
  params: {
    name: containerAppName
    location: location
    tags: tags
    environmentId: environment.outputs.id
    pullIdentityId: pullIdentity.outputs.id
    registryLoginServer: registry.outputs.loginServer
    rolloutStage: rolloutStage
    revisionSuffix: appRevisionSuffix
    image: isPublic ? publicIngressCheck!.outputs.approvedImage : desiredImage
    deviceSecretUri: grantDeviceSecret && !isPlaceholder
      ? (vault.properties.?enablePurgeProtection == true && vault.properties.?enableRbacAuthorization == true
          ? uri(vault.properties.vaultUri, 'secrets/${deviceSecretName}')
          : fail('The staging vault must have both purge protection and RBAC enabled.'))
      : ''
    cosmosEndpoint: cosmosAccount.properties.documentEndpoint
    cosmosDatabase: cosmosDatabaseName
    cosmosContainer: cosmos.outputs.containerName
    foundryEndpoint: 'https://${foundryAccountName}.services.ai.azure.com/openai/v1'
    foundryDeployment: foundryDeploymentName
    updateBlobEndpoint: updateSettingsEnabled ? updateStorage!.outputs.blobEndpoint : ''
    updateBlobContainer: updateSettingsEnabled ? updateBlobContainerName : ''
    minimumSupportedClientVersion: updateSettingsEnabled ? minimumSupportedClientVersion : ''
  }
}

module updateRoles './modules/update-storage-roles.bicep' = if (enableUpdateStorage) {
  scope: appGroup
  params: {
    accountName: updateStorageName
    containerName: updateStorage!.outputs.containerName
    appPrincipalId: app.outputs.principalId
    publisherPrincipalId: updatePublisherPrincipalId
  }
}

module vaultRoles './modules/role-assignments.bicep' = if (deviceSecretReady || !empty(deployerObjectId)) {
  scope: appGroup
  params: {
    vaultName: vaultName
    deviceSecretName: deviceSecretName
    appPrincipalId: app.outputs.principalId
    grantDeviceSecret: grantDeviceSecret
    deployerObjectId: temporaryOperator
  }
}

module cosmosRole './modules/cosmos-role-assignment.bicep' = {
  scope: appGroup
  params: {
    accountName: cosmosAccountName
    databaseName: cosmosDatabaseName
    containerName: cosmos.outputs.containerName
    appPrincipalId: app.outputs.principalId
  }
}

module foundryRole './modules/foundry-role.bicep' = {
  scope: sharedGroup
  params: {
    accountName: foundryAccountName
    roleName: foundryRoleName
    appPrincipalId: app.outputs.principalId
  }
}

output containerAppId string = app.outputs.id
output containerAppPrincipalId string = app.outputs.principalId
output publicFqdn string? = app.outputs.?publicFqdn
output registryLoginServer string = registry.outputs.loginServer
output stagingVaultId string = vault.id
output temporarySecretsOfficerAssignmentId string? = empty(deployerObjectId) ? null : vaultRoles!.outputs.?temporarySecretsOfficerAssignmentId
output updateBlobEndpoint string? = enableUpdateStorage ? updateStorage!.outputs.blobEndpoint : null
output updateBlobContainerName string? = enableUpdateStorage ? updateStorage!.outputs.containerName : null
