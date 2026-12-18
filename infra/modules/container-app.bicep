targetScope = 'resourceGroup'

param name string
param environmentName string
param location string = resourceGroup().location
param tags object = {}
param serviceName string
param logAnalyticsWorkspaceName string
param registryServer string

// Placeholder so the app can be provisioned before the real image exists in ACR; `azd deploy` replaces it and
// links the registry via the app's system-assigned identity.
param containerImage string = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'

param targetPort int = 8080

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: logAnalyticsWorkspaceName
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: environmentName
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: workspace.properties.customerId
        sharedKey: workspace.listKeys().primarySharedKey
      }
    }
  }
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: name
  location: location
  tags: union(tags, { 'azd-service-name': serviceName })
  identity: { type: 'SystemAssigned' }
  properties: {
    environmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      // Pull from ACR with the app's own identity (AcrPull is granted in acr-pull-role.bicep).
      registries: [
        {
          server: registryServer
          identity: 'system'
        }
      ]
      ingress: {
        // Public website: reachable from the internet, no authentication.
        external: true
        targetPort: targetPort
        transport: 'auto'
        allowInsecure: false
      }
    }
    template: {
      containers: [
        {
          name: serviceName
          image: containerImage
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            { name: 'PORT', value: string(targetPort) }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 3
        rules: [
          {
            name: 'http'
            http: { metadata: { concurrentRequests: '50' } }
          }
        ]
      }
    }
  }
}

output name string = app.name
output fqdn string = app.properties.configuration.ingress.fqdn
output principalId string = app.identity.principalId
