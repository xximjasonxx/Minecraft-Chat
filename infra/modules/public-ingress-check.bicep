param appName string
param expectedImage string

resource currentApp 'Microsoft.App/containerApps@2026-07-01' existing = {
  name: appName
}

var current = currentApp.properties
var ingress = current.?configuration.?ingress
var matchingImage = current.?template.?containers[?0].?image == expectedImage
var latestRevision = current.?latestRevisionName
var readyRevision = !empty(latestRevision ?? '') && current.?latestReadyRevisionName == latestRevision
var inPrivateSmoke = ingress == null && current.?template.?scale.?minReplicas == 1
var alreadyPublic = ingress.?external == true && ingress.?allowInsecure == false

// This is an ARM configuration check, not a substitute for the operator's private smoke test.
output approvedImage string = matchingImage && readyRevision && (inPrivateSmoke || alreadyPublic) && current.?provisioningState == 'Succeeded'
  ? expectedImage
  : fail('Public ingress requires the same ready digest already deployed in privateSmoke or public. Verify the private smoke before opting in.')
