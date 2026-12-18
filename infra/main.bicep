targetScope = 'subscription'

@minLength(1)
@maxLength(30)
@description('Name of the azd environment; used to derive resource names.')
param environmentName string

@minLength(1)
@description('Primary Azure region for all resources.')
param location string

var resourceSuffix = take(uniqueString(subscription().id, environmentName, location), 6)
var tags = { 'azd-env-name': environmentName }

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module monitoring './modules/monitoring.bicep' = {
  name: 'monitoring'
  scope: rg
  params: {
    name: 'log-${environmentName}-${resourceSuffix}'
    location: location
    tags: tags
  }
}

module registry './modules/container-registry.bicep' = {
  name: 'registry'
  scope: rg
  params: {
    name: replace('cr${environmentName}${resourceSuffix}', '-', '')
    location: location
    tags: tags
  }
}

module web './modules/container-app.bicep' = {
  name: 'web'
  scope: rg
  params: {
    name: 'ca-web-${resourceSuffix}'
    environmentName: 'cae-${environmentName}-${resourceSuffix}'
    location: location
    tags: tags
    serviceName: 'web'
    logAnalyticsWorkspaceName: monitoring.outputs.name
    registryServer: registry.outputs.loginServer
  }
}

// Separate module so neither the registry nor the app depends on the role assignment (no circular dependency).
module acrPull './modules/acr-pull-role.bicep' = {
  name: 'acrPull'
  scope: rg
  params: {
    registryName: registry.outputs.name
    principalId: web.outputs.principalId
  }
}

output AZURE_RESOURCE_GROUP string = rg.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = registry.outputs.loginServer
output AZURE_LOG_ANALYTICS_WORKSPACE_ID string = monitoring.outputs.id
output WEB_URL string = 'https://${web.outputs.fqdn}'
