import { InstancesClient, DisksClient, ZoneOperationsClient, MachineTypesClient, AcceleratorTypesClient } from '@google-cloud/compute';
import { GoogleAuth } from 'google-auth-library';
import * as vscode from 'vscode';

export interface GCEDisk {
    name: string;
    zone: string;
    sizeGb: string;
    type: string;
    sourceImage?: string;
}

export interface GCEInstance {
    name: string;
    zone: string;
    status: string; // RUNNING, TERMINATED, SUSPENDED, etc.
    machineType: string;
    hasGpu: boolean; // True if instance has GPU accelerators attached
    disks: Array<{
        source: string;
        boot: boolean;
    }>;
}

export class GCEService {
    private instancesClient: InstancesClient | null = null;
    private disksClient: DisksClient | null = null;
    private operationsClient: ZoneOperationsClient | null = null;
    private machineTypesClient: MachineTypesClient | null = null;
    private acceleratorTypesClient: AcceleratorTypesClient | null = null;
    private projectId: string | null = null;
    private defaultZone: string | null = null;
    private initialized: boolean = false;
    private credentials: any = null;

    // Cache for machine types and GPU types (refreshed periodically)
    private machineTypesCache: string[] = [];
    private gpuTypesCache: string[] = [];
    private cacheTimestamp: number = 0;
    private readonly CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

    constructor() {
        // Initialize will be called separately
    }

    /**
     * Set credentials from service account JSON (in-memory, no file needed)
     */
    setCredentials(credentialsJson: string): void {
        try {
            this.credentials = JSON.parse(credentialsJson);
            console.log(`GCE Service: Credentials set for project: ${this.credentials.project_id}`);
        } catch (error) {
            console.error('GCE Service: Failed to parse credentials:', error);
            this.credentials = null;
        }
    }

    /**
     * Initialize the GCE service with project and authentication
     */
    async initialize(): Promise<boolean> {
        console.log('GCE Service: Starting initialization...');
        try {
            // Get project ID from configuration
            const config = vscode.workspace.getConfiguration('gcevm');
            this.projectId = config.get<string>('projectId') || null;
            this.defaultZone = config.get<string>('defaultZone') || 'us-west1-b';

            console.log(`GCE Service: Project ID: ${this.projectId || 'NOT SET'}`);
            console.log(`GCE Service: Default Zone: ${this.defaultZone}`);

            // Check if credentials are set
            if (this.credentials) {
                console.log(`GCE Service: Using in-memory credentials`);
            } else {
                console.warn('GCE Service: No credentials set. Please set up credentials via the extension.');
            }

            if (!this.projectId) {
                console.warn('GCE Service: Project ID not configured');
                vscode.window.showWarningMessage(
                    'GCE Project ID not configured. Please set gcevm.projectId in settings.',
                    'Open Settings'
                ).then(selection => {
                    if (selection === 'Open Settings') {
                        vscode.commands.executeCommand('workbench.action.openSettings', 'gcevm.projectId');
                    }
                });
                return false;
            }

            // Initialize Google Cloud clients with in-memory credentials
            console.log('GCE Service: Initializing Google Cloud clients...');
            try {
                const clientOptions: any = {};

                if (this.credentials) {
                    // Create GoogleAuth with in-memory credentials
                    const auth = new GoogleAuth({
                        credentials: this.credentials,
                        scopes: ['https://www.googleapis.com/auth/cloud-platform']
                    });
                    clientOptions.auth = auth;
                    console.log('GCE Service: Using in-memory credentials for authentication');
                }

                this.instancesClient = new InstancesClient(clientOptions);
                console.log('GCE Service: InstancesClient created');
                this.disksClient = new DisksClient(clientOptions);
                console.log('GCE Service: DisksClient created');
                this.operationsClient = new ZoneOperationsClient(clientOptions);
                console.log('GCE Service: ZoneOperationsClient created');
                this.machineTypesClient = new MachineTypesClient(clientOptions);
                console.log('GCE Service: MachineTypesClient created');
                this.acceleratorTypesClient = new AcceleratorTypesClient(clientOptions);
                console.log('GCE Service: AcceleratorTypesClient created');
            } catch (clientError) {
                console.error('GCE Service: Failed to create Google Cloud clients:', clientError);
                throw new Error(`Failed to create Google Cloud clients. Please set up authentication: ${clientError}`);
            }

            this.initialized = true;
            console.log('GCE Service: Initialization completed successfully');
            return true;
        } catch (error) {
            console.error('GCE Service: Initialization FAILED:', error);
            vscode.window.showErrorMessage(`Failed to initialize GCE service: ${error}`);
            return false;
        }
    }

    /**
     * Check if service is initialized and ready
     */
    isInitialized(): boolean {
        return this.initialized && this.projectId !== null;
    }

    /**
     * Reinitialize the GCE service (useful after credentials change)
     */
    async reinitialize(): Promise<boolean> {
        console.log('GCE Service: Reinitialize...');
        this.initialized = false;
        this.instancesClient = null;
        this.disksClient = null;
        this.operationsClient = null;
        this.machineTypesClient = null;
        this.acceleratorTypesClient = null;
        // Clear caches
        this.machineTypesCache = [];
        this.gpuTypesCache = [];
        this.cacheTimestamp = 0;
        return await this.initialize();
    }

    /**
     * Get all disks in the project across all zones using aggregatedList
     * This is much faster than listing zones individually
     */
    async listAllDisks(): Promise<GCEDisk[]> {
        console.log('GCE Service: listAllDisks called (using aggregatedList)');

        if (!this.isInitialized() || !this.disksClient || !this.projectId) {
            console.error('GCE Service: listAllDisks - Service not initialized');
            throw new Error('GCE service not initialized');
        }

        const disks: GCEDisk[] = [];

        try {
            console.log('GCE Service: Fetching disks across all zones with aggregatedList...');

            // Use aggregatedList to get all disks in one API call
            const aggListIterable = this.disksClient.aggregatedListAsync({
                project: this.projectId,
            });

            // Iterate through all zones
            for await (const [zone, disksScopedList] of aggListIterable) {
                // zone is in format "zones/us-west1-b" or "regions/us-west1"
                // We only care about zonal disks (not regional)
                if (!zone.startsWith('zones/')) {
                    continue;
                }

                const zoneName = zone.replace('zones/', '');
                const disksList = disksScopedList.disks || [];

                if (disksList.length > 0) {
                    console.log(`GCE Service: Zone ${zoneName} has ${disksList.length} disks`);

                    for (const disk of disksList) {
                        if (disk.name) {
                            console.log(`GCE Service: Found disk ${disk.name} in zone ${zoneName}`);
                            disks.push({
                                name: disk.name,
                                zone: zoneName,
                                sizeGb: disk.sizeGb?.toString() || '0',
                                type: disk.type?.split('/').pop() || 'unknown',
                                sourceImage: disk.sourceImage?.split('/').pop(),
                            });
                        }
                    }
                }
            }

            console.log(`GCE Service: listAllDisks returning ${disks.length} total disks`);
            return disks;
        } catch (error) {
            console.error('GCE Service: listAllDisks error:', error);
            vscode.window.showErrorMessage(`Failed to list disks: ${error}`);
            return [];
        }
    }

    /**
     * Get a specific instance by name and zone
     */
    async getInstance(name: string, zone?: string): Promise<GCEInstance | null> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            return null;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            return null;
        }

        try {
            const [instance] = await this.instancesClient.get({
                project: this.projectId,
                zone: targetZone,
                instance: name,
            });

            if (!instance || !instance.name) {
                return null;
            }

            // Check if instance has GPU accelerators
            const hasGpu = (instance.guestAccelerators && instance.guestAccelerators.length > 0) || false;

            return {
                name: instance.name,
                zone: targetZone,
                status: instance.status || 'UNKNOWN',
                machineType: instance.machineType?.split('/').pop() || 'unknown',
                hasGpu: hasGpu,
                disks: (instance.disks || []).map(disk => ({
                    source: disk.source?.split('/').pop() || '',
                    boot: disk.boot || false,
                })),
            };
        } catch (error: any) {
            // If error is 404, instance doesn't exist - this is expected
            if (error.code === 404 || error.code === 5) {
                return null;
            }
            console.error(`Error getting instance ${name}:`, error);
            return null;
        }
    }

    /**
     * Search for an instance across all zones using aggregatedList
     */
    async findInstance(name: string): Promise<GCEInstance | null> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            return null;
        }

        try {
            // Use aggregatedList with filter to find specific instance
            const aggListIterable = this.instancesClient.aggregatedListAsync({
                project: this.projectId,
                filter: `name="${name}"`,
            });

            // Iterate through zones to find the instance
            for await (const [zone, instancesScopedList] of aggListIterable) {
                // zone is in format "zones/us-west1-b"
                if (!zone.startsWith('zones/')) {
                    continue;
                }

                const instancesList = instancesScopedList.instances || [];
                if (instancesList.length > 0) {
                    const instance = instancesList[0];
                    if (instance && instance.name === name) {
                        const zoneName = zone.replace('zones/', '');
                        const hasGpu = (instance.guestAccelerators && instance.guestAccelerators.length > 0) || false;

                        return {
                            name: instance.name,
                            zone: zoneName,
                            status: instance.status || 'UNKNOWN',
                            machineType: instance.machineType?.split('/').pop() || 'unknown',
                            hasGpu: hasGpu,
                            disks: (instance.disks || []).map(disk => ({
                                source: disk.source?.split('/').pop() || '',
                                boot: disk.boot || false,
                            })),
                        };
                    }
                }
            }

            return null;
        } catch (error) {
            console.error(`Error finding instance ${name}:`, error);
            return null;
        }
    }

    /**
     * Start/Launch a VM instance from a disk
     */
    async startInstance(name: string, zone?: string): Promise<boolean> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            return false;
        }

        try {
            const startParams = {
                project: this.projectId,
                zone: targetZone,
                instance: name,
            };
            console.log('GCE Service: startInstance called with parameters:', JSON.stringify(startParams, null, 2));

            const [operation] = await this.instancesClient.start(startParams);

            // Wait for operation to complete
            if (operation && operation.name && this.operationsClient) {
                await this.waitForOperation(operation.name, targetZone);
            }

            return true;
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to start instance ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Parse maxRunDuration string (e.g., "2h", "30m", "1d2h30m") to seconds
     */
    private parseMaxRunDuration(duration: string): string {
        if (!duration || duration.trim() === '') {
            return '0';
        }

        let totalSeconds = 0;
        const regex = /(\d+)([dhms])/g;
        let match;

        while ((match = regex.exec(duration.toLowerCase())) !== null) {
            const value = parseInt(match[1]);
            const unit = match[2];

            switch (unit) {
                case 'd':
                    totalSeconds += value * 24 * 60 * 60;
                    break;
                case 'h':
                    totalSeconds += value * 60 * 60;
                    break;
                case 'm':
                    totalSeconds += value * 60;
                    break;
                case 's':
                    totalSeconds += value;
                    break;
            }
        }

        return totalSeconds.toString();
    }

    /**
     * Create a new VM instance from a disk with specified configuration
     */
    async createInstance(
        name: string,
        diskName: string,
        machineType: string,
        zone?: string,
        gpuType?: string,
        gpuCount?: number,
        maxRunDuration?: string
    ): Promise<boolean> {
        console.log('=== createInstance called ===');
        console.log('Arguments:', { name, diskName, machineType, zone, gpuType, gpuCount, maxRunDuration });

        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            console.error('GCE Service: Cannot create instance - service not initialized');
            console.error('isInitialized:', this.isInitialized());
            console.error('has instancesClient:', !!this.instancesClient);
            console.error('has projectId:', !!this.projectId);
            vscode.window.showErrorMessage('GCE Service not initialized. Please check credentials and settings.');
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            console.error('GCE Service: No zone specified for instance creation');
            vscode.window.showErrorMessage('No zone specified for instance creation');
            return false;
        }

        console.log(`Using zone: ${targetZone}`);

        try {
            // Check if instance already exists to avoid duplicate creation
            console.log(`GCE Service: Checking if instance ${name} already exists in zone ${targetZone}...`);
            const existingInstance = await this.getInstance(name, targetZone);
            if (existingInstance) {
                console.log(`GCE Service: Instance ${name} already exists with status ${existingInstance.status}`);
                vscode.window.showWarningMessage(
                    `VM instance "${name}" already exists with status ${existingInstance.status}. Use the refresh button to update the view.`
                );
                return false;
            }
            console.log(`GCE Service: No existing instance found for ${name}, proceeding with creation...`);

            // Build the instance configuration matching gcloud command in gcli file
            const instanceConfig: any = {
                name: name,
                machineType: `zones/${targetZone}/machineTypes/${machineType}`,
                disks: [
                    {
                        boot: true,
                        autoDelete: false,
                        mode: 'READ_WRITE',
                        source: `projects/${this.projectId}/zones/${targetZone}/disks/${diskName}`,
                        deviceName: diskName,
                    }
                ],
                networkInterfaces: [
                    {
                        network: 'global/networks/default',
                        stackType: 'IPV4_ONLY',
                        accessConfigs: [
                            {
                                name: 'External NAT',
                                type: 'ONE_TO_ONE_NAT',
                                networkTier: 'PREMIUM',
                            }
                        ]
                    }
                ],
                // Service account removed to avoid permission issues
                // If your service account needs iam.serviceAccountUser role, you can re-enable this:
                // serviceAccounts: [
                //     {
                //         email: 'default',
                //         scopes: [
                //             'https://www.googleapis.com/auth/devstorage.read_only',
                //             'https://www.googleapis.com/auth/logging.write',
                //             'https://www.googleapis.com/auth/monitoring.write',
                //             'https://www.googleapis.com/auth/service.management.readonly',
                //             'https://www.googleapis.com/auth/servicecontrol',
                //             'https://www.googleapis.com/auth/trace.append',
                //         ]
                //     }
                // ],
                // Metadata
                metadata: {
                    items: [
                        {
                            key: 'enable-osconfig',
                            value: 'TRUE',
                        }
                    ]
                },
                // Shielded VM settings
                shieldedInstanceConfig: {
                    enableSecureBoot: false,
                    enableVtpm: true,
                    enableIntegrityMonitoring: true,
                },
                // Labels
                labels: {
                    'goog-ec-src': 'vm_add-gcevm',
                },
                // Use SPOT instances for cost savings
                // Note: SPOT instances cannot have preemptible field set
                // instanceTerminationAction: 'DELETE' means instance is deleted on preemption (not just stopped)
                scheduling: {
                    onHostMaintenance: 'TERMINATE',
                    automaticRestart: false,
                    provisioningModel: 'SPOT',
                    instanceTerminationAction: 'DELETE',
                },
            };

            // Add GPU accelerators if specified
            if (gpuType && gpuCount) {
                instanceConfig.guestAccelerators = [
                    {
                        acceleratorType: `zones/${targetZone}/acceleratorTypes/${gpuType}`,
                        acceleratorCount: gpuCount,
                    }
                ];
                // GPU instances already have TERMINATE maintenance policy from SPOT config above
            }

            const createParams = {
                project: this.projectId,
                zone: targetZone,
                instanceResource: instanceConfig,
            };

            console.log('=== GCE Service: createInstance called ===');
            console.log('VM Name:', name);
            console.log('Disk Name:', diskName);
            console.log('Machine Type:', machineType);
            console.log('Zone:', targetZone);
            console.log('GPU Type:', gpuType);
            console.log('GPU Count:', gpuCount);
            console.log('Max Run Duration:', maxRunDuration);
            console.log('Full Parameters:', JSON.stringify(createParams, null, 2));
            console.log('==========================================');

            const [operation] = await this.instancesClient.insert(createParams);

            console.log('Insert operation initiated:', operation?.name || 'no operation name');

            // Wait for operation to complete
            if (operation && operation.name && this.operationsClient) {
                await this.waitForOperation(operation.name, targetZone);
            }

            console.log(`GCE Service: Instance ${name} created successfully`);
            return true;
        } catch (error) {
            console.error('GCE Service: Failed to create instance:', error);
            vscode.window.showErrorMessage(`Failed to create instance ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Suspend a running VM instance
     */
    async suspendInstance(name: string, zone?: string): Promise<boolean> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            return false;
        }

        try {
            const [operation] = await this.instancesClient.suspend({
                project: this.projectId,
                zone: targetZone,
                instance: name,
            });

            if (operation && operation.name && this.operationsClient) {
                await this.waitForOperation(operation.name, targetZone);
            }

            return true;
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to suspend instance ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Stop a VM instance (moves to TERMINATED state)
     */
    async stopInstance(name: string, zone?: string): Promise<boolean> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            return false;
        }

        try {
            const [operation] = await this.instancesClient.stop({
                project: this.projectId,
                zone: targetZone,
                instance: name,
            });

            if (operation && operation.name && this.operationsClient) {
                await this.waitForOperation(operation.name, targetZone);
            }

            return true;
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to stop instance ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Set max run duration on a running instance
     * @param maxRunDuration - Duration string like "2h", "30m", etc. Empty/null to clear
     */
    async setMaxRunDuration(name: string, maxRunDuration: string | null, zone?: string): Promise<boolean> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            console.error('GCE Service: Cannot set max run duration - service not initialized');
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            console.error('GCE Service: No zone specified');
            return false;
        }

        try {
            const { exec } = require('child_process');
            const { promisify } = require('util');
            const execPromise = promisify(exec);

            let command: string;
            if (maxRunDuration && maxRunDuration.trim() !== '') {
                // Set the max run duration
                command = `gcloud compute instances set-scheduling "${name}" --zone="${targetZone}" --project="${this.projectId}" --max-run-duration="${maxRunDuration}"`;
                console.log(`GCE Service: Setting max run duration to ${maxRunDuration} for ${name}`);
            } else {
                // Clear the max run duration
                command = `gcloud compute instances set-scheduling "${name}" --zone="${targetZone}" --project="${this.projectId}" --clear-max-run-duration`;
                console.log(`GCE Service: Clearing max run duration for ${name}`);
            }

            await execPromise(command);
            console.log(`GCE Service: Successfully updated max run duration for ${name}`);
            return true;
        } catch (error) {
            console.error(`GCE Service: Failed to set max run duration for ${name}:`, error);
            vscode.window.showErrorMessage(`Failed to update max run duration for ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Delete a VM instance completely (removes the instance, leaves disk)
     */
    async deleteInstance(name: string, zone?: string): Promise<boolean> {
        if (!this.isInitialized() || !this.instancesClient || !this.projectId) {
            console.error('GCE Service: Cannot delete instance - service not initialized');
            return false;
        }

        const targetZone = zone || this.defaultZone;
        if (!targetZone) {
            console.error('GCE Service: No zone specified for instance deletion');
            return false;
        }

        try {
            console.log(`GCE Service: Deleting instance ${name} in zone ${targetZone}...`);
            const [operation] = await this.instancesClient.delete({
                project: this.projectId,
                zone: targetZone,
                instance: name,
            });

            if (operation && operation.name && this.operationsClient) {
                await this.waitForOperation(operation.name, targetZone);
            }

            console.log(`GCE Service: Instance ${name} deleted successfully`);
            return true;
        } catch (error) {
            console.error('GCE Service: Failed to delete instance:', error);
            vscode.window.showErrorMessage(`Failed to delete instance ${name}: ${error}`);
            return false;
        }
    }

    /**
     * Wait for a zone operation to complete
     */
    private async waitForOperation(operationName: string, zone: string): Promise<void> {
        if (!this.operationsClient || !this.projectId) {
            return;
        }

        let attempts = 0;
        const maxAttempts = 60; // 5 minutes max

        while (attempts < maxAttempts) {
            try {
                const [operation] = await this.operationsClient.get({
                    project: this.projectId,
                    zone: zone,
                    operation: operationName,
                });

                if (operation.status === 'DONE') {
                    if (operation.error) {
                        throw new Error(`Operation failed: ${JSON.stringify(operation.error)}`);
                    }
                    return;
                }

                // Wait 5 seconds before checking again
                await new Promise(resolve => setTimeout(resolve, 5000));
                attempts++;
            } catch (error) {
                throw error;
            }
        }

        throw new Error('Operation timeout');
    }

    /**
     * Get project ID
     */
    getProjectId(): string | null {
        return this.projectId;
    }

    /**
     * Get default zone
     */
    getDefaultZone(): string | null {
        return this.defaultZone;
    }

    /**
     * Get available machine types for the default zone
     * Returns cached results if available and not expired
     */
    async getMachineTypes(): Promise<string[]> {
        // Check cache
        const now = Date.now();
        if (this.machineTypesCache.length > 0 && (now - this.cacheTimestamp) < this.CACHE_TTL_MS) {
            console.log(`GCE Service: Returning ${this.machineTypesCache.length} machine types from cache`);
            return this.machineTypesCache;
        }

        if (!this.isInitialized() || !this.machineTypesClient || !this.projectId) {
            console.warn('GCE Service: Cannot fetch machine types - service not initialized');
            return [];
        }

        const zone = this.defaultZone;
        if (!zone) {
            console.warn('GCE Service: No default zone set');
            return [];
        }

        try {
            console.log(`GCE Service: Fetching machine types for zone ${zone}...`);
            const [machineTypes] = await this.machineTypesClient.list({
                project: this.projectId,
                zone: zone,
            });

            this.machineTypesCache = machineTypes
                .map(mt => mt.name)
                .filter((name): name is string => name !== null && name !== undefined)
                .sort();

            this.cacheTimestamp = now;
            console.log(`GCE Service: Fetched ${this.machineTypesCache.length} machine types`);
            return this.machineTypesCache;
        } catch (error) {
            console.error('GCE Service: Error fetching machine types:', error);
            return [];
        }
    }

    /**
     * Get available GPU/accelerator types for the default zone
     * Returns cached results if available and not expired
     */
    async getGPUTypes(): Promise<string[]> {
        // Check cache
        const now = Date.now();
        if (this.gpuTypesCache.length > 0 && (now - this.cacheTimestamp) < this.CACHE_TTL_MS) {
            console.log(`GCE Service: Returning ${this.gpuTypesCache.length} GPU types from cache`);
            return this.gpuTypesCache;
        }

        if (!this.isInitialized() || !this.acceleratorTypesClient || !this.projectId) {
            console.warn('GCE Service: Cannot fetch GPU types - service not initialized');
            return [];
        }

        const zone = this.defaultZone;
        if (!zone) {
            console.warn('GCE Service: No default zone set');
            return [];
        }

        try {
            console.log(`GCE Service: Fetching GPU types for zone ${zone}...`);
            const [acceleratorTypes] = await this.acceleratorTypesClient.list({
                project: this.projectId,
                zone: zone,
            });

            this.gpuTypesCache = acceleratorTypes
                .map(at => at.name)
                .filter((name): name is string => name !== null && name !== undefined)
                .sort();

            this.cacheTimestamp = now;
            console.log(`GCE Service: Fetched ${this.gpuTypesCache.length} GPU types`);
            return this.gpuTypesCache;
        } catch (error) {
            console.error('GCE Service: Error fetching GPU types:', error);
            return [];
        }
    }
}

// Singleton instance
export const gceService = new GCEService();
