import * as vscode from 'vscode';
import { MachineTemplate, generateTemplateName } from './templateProvider';
import { gceService, GCEDisk, GCEInstance } from './gceService';

// VM status type - maps to GCE status values
type VMStatus = 'running' | 'stopped' | 'paused' | 'unknown';

// Storage for template assignments to stopped VMs
// Maps VM name to template
const VM_TEMPLATE_ASSIGNMENTS = new Map<string, MachineTemplate>();

export class GCEVMProvider implements vscode.TreeDataProvider<VMItem | VMDetailItem | WelcomeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<VMItem | VMDetailItem | WelcomeItem | undefined | null | void> = new vscode.EventEmitter<VMItem | VMDetailItem | WelcomeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<VMItem | VMDetailItem | WelcomeItem | undefined | null | void> = this._onDidChangeTreeData.event;
    private disksCache: GCEDisk[] = [];
    private instancesCache: Map<string, GCEInstance> = new Map();
    private hasCredentials: boolean = false;

    constructor() {}

    setHasCredentials(hasCredentials: boolean): void {
        this.hasCredentials = hasCredentials;
    }

    async refresh(fullScan: boolean = false): Promise<void> {
        if (fullScan) {
            // Full refresh: clear cache and reload everything from GCE
            console.log('GCEVMProvider.refresh: Full scan requested');
            this.disksCache = [];
            this.instancesCache.clear();
        } else {
            // Quick refresh: only update instance statuses for known disks
            console.log('GCEVMProvider.refresh: Quick refresh (instance status only)');
            await this.updateInstanceStatuses();
        }
        this._onDidChangeTreeData.fire();
    }

    /**
     * Quick update: only refresh instance statuses for existing disks in cache
     */
    private async updateInstanceStatuses(): Promise<void> {
        if (this.disksCache.length === 0) {
            // No cache yet, do nothing (will load on demand)
            return;
        }

        console.log('GCEVMProvider.updateInstanceStatuses: Updating statuses for cached disks...');
        const instanceChecks = this.disksCache.map(async (disk) => {
            const instance = await gceService.findInstance(disk.name);
            if (instance) {
                this.instancesCache.set(disk.name, instance);
            } else {
                // Instance no longer exists, remove from cache
                this.instancesCache.delete(disk.name);
            }
        });

        await Promise.all(instanceChecks);
        console.log('GCEVMProvider.updateInstanceStatuses: Status update completed');
    }

    assignTemplate(vmName: string, template: MachineTemplate): void {
        VM_TEMPLATE_ASSIGNMENTS.set(vmName, template);
        this._onDidChangeTreeData.fire();
    }

    getAssignedTemplate(vmName: string): MachineTemplate | undefined {
        return VM_TEMPLATE_ASSIGNMENTS.get(vmName);
    }

    async getRunningAndPausedCount(): Promise<number> {
        // Ensure we have instance data
        await this.loadDisksAndInstances();

        let count = 0;
        this.instancesCache.forEach((instance) => {
            if (instance.status === 'RUNNING' || instance.status === 'SUSPENDED') {
                count++;
            }
        });
        return count;
    }

    getTreeItem(element: VMItem | VMDetailItem | WelcomeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: VMItem | VMDetailItem | WelcomeItem): Promise<(VMItem | VMDetailItem | WelcomeItem)[]> {
        console.log('GCEVMProvider.getChildren called, element:', element?.label || 'root');

        if (!element) {
            // Check if credentials are set up
            if (!this.hasCredentials) {
                console.log('GCEVMProvider: No credentials, showing welcome message');
                return [new WelcomeItem()];
            }

            // Root level - show VMs based on available disks
            console.log('GCEVMProvider: Loading root level VMs...');
            await this.loadDisksAndInstances();

            console.log(`GCEVMProvider: Found ${this.disksCache.length} disks`);
            if (this.disksCache.length === 0) {
                console.warn('GCEVMProvider: No disks found, returning empty list');
                return [];
            }

            const vmItems = this.disksCache.map(disk => {
                const instance = this.instancesCache.get(disk.name);
                const status = this.mapGCEStatus(instance?.status);
                const assignedTemplate = VM_TEMPLATE_ASSIGNMENTS.get(disk.name);

                console.log(`GCEVMProvider: Creating VM item for ${disk.name}, status: ${status}`);
                return new VMItem(
                    disk.name,
                    status,
                    assignedTemplate,
                    disk,
                    instance
                );
            });

            console.log(`GCEVMProvider: Returning ${vmItems.length} VM items`);
            return vmItems;
        } else if (element instanceof VMItem) {
            // VM expanded - show details
            console.log(`GCEVMProvider: Getting details for VM ${element.vmName}`);
            return element.getDetails();
        }
        return [];
    }

    private async loadDisksAndInstances(): Promise<void> {
        console.log('GCEVMProvider.loadDisksAndInstances: Starting...');

        // Only load if cache is empty
        if (this.disksCache.length > 0) {
            console.log('GCEVMProvider.loadDisksAndInstances: Using cached data');
            return;
        }

        console.log('GCEVMProvider.loadDisksAndInstances: Checking GCE service initialization...');
        if (!gceService.isInitialized()) {
            console.log('GCEVMProvider.loadDisksAndInstances: GCE service not initialized, initializing now...');
            try {
                const initialized = await gceService.initialize();
                if (!initialized) {
                    console.error('GCEVMProvider.loadDisksAndInstances: GCE service initialization failed');
                    vscode.window.showErrorMessage(
                        'GCE VM Manager: Failed to initialize. Please check your project ID and authentication.',
                        'Setup Guide'
                    ).then(selection => {
                        if (selection === 'Setup Guide') {
                            vscode.env.openExternal(vscode.Uri.parse('https://cloud.google.com/docs/authentication/getting-started'));
                        }
                    });
                    return;
                }
                console.log('GCEVMProvider.loadDisksAndInstances: GCE service initialized successfully');
            } catch (initError) {
                console.error('GCEVMProvider.loadDisksAndInstances: Exception during initialization:', initError);
                const errorMsg = String(initError);
                if (errorMsg.includes('Could not load the default credentials')) {
                    vscode.window.showErrorMessage(
                        'GCE VM Manager: No credentials found. Please run: gcloud auth application-default login',
                        'Open Terminal'
                    ).then(selection => {
                        if (selection === 'Open Terminal') {
                            vscode.window.createTerminal('GCE Setup').show();
                        }
                    });
                } else {
                    vscode.window.showErrorMessage(`GCE VM Manager: Initialization failed: ${errorMsg}`);
                }
                return;
            }
        }

        try {
            // Show progress notification for disk scanning
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'GCE VM Manager',
                cancellable: false
            }, async (progress) => {
                // Load all disks
                progress.report({ message: 'Scanning all zones for disks... This may take a moment.' });
                console.log('GCEVMProvider.loadDisksAndInstances: Fetching disks from GCE...');
                this.disksCache = await gceService.listAllDisks();
                console.log(`GCEVMProvider.loadDisksAndInstances: Retrieved ${this.disksCache.length} disks`);

                // For each disk, check if there's a VM with the same name
                progress.report({ message: `Checking VM instances for ${this.disksCache.length} disks...` });
                console.log('GCEVMProvider.loadDisksAndInstances: Checking for VM instances...');
                const instanceChecks = this.disksCache.map(async (disk) => {
                    console.log(`GCEVMProvider.loadDisksAndInstances: Checking instance for disk ${disk.name}`);
                    const instance = await gceService.findInstance(disk.name);
                    if (instance) {
                        console.log(`GCEVMProvider.loadDisksAndInstances: Found instance for ${disk.name}, status: ${instance.status}`);
                        this.instancesCache.set(disk.name, instance);
                    } else {
                        console.log(`GCEVMProvider.loadDisksAndInstances: No instance found for ${disk.name}`);
                    }
                });

                await Promise.all(instanceChecks);
                progress.report({ message: 'Scan complete!' });
                console.log('GCEVMProvider.loadDisksAndInstances: Completed successfully');
            });
        } catch (error) {
            console.error('GCEVMProvider.loadDisksAndInstances: Error:', error);
            vscode.window.showErrorMessage(`Failed to load VMs: ${error}`);
        }
    }

    private mapGCEStatus(gceStatus?: string): VMStatus {
        if (!gceStatus) {
            // No instance exists at all - only disk
            return 'stopped';
        }

        // Map GCE status to our simplified status
        // Our terminology:
        // - stopped = no VM instance exists (only disk)
        // - paused = VM instance exists but not running (SUSPENDED or TERMINATED)
        // - running = VM instance is running
        switch (gceStatus.toUpperCase()) {
            case 'RUNNING':
                return 'running';
            case 'SUSPENDED':
            case 'TERMINATED':
            case 'STOPPED':
                // Instance exists but is not running
                return 'paused';
            default:
                return 'unknown';
        }
    }
}

export class VMItem extends vscode.TreeItem {
    constructor(
        public readonly vmName: string,
        public readonly status: VMStatus,
        public readonly assignedTemplate: MachineTemplate | undefined,
        public readonly disk: GCEDisk,
        public readonly instance?: GCEInstance
    ) {
        super(vmName, vscode.TreeItemCollapsibleState.Collapsed);

        // Set tooltip and description
        if (status === 'stopped' && assignedTemplate) {
            // Include template in tooltip but not in description (collapsed view)
            const templateName = generateTemplateName(assignedTemplate);
            this.tooltip = `${this.vmName} (${status}) - Template: ${templateName}`;
        } else {
            this.tooltip = `${this.vmName} (${status})`;
        }

        // Description always just shows status (like running/paused VMs)
        this.description = status;

        // Set icon based on status
        // green = running, red = paused (instance exists but not running), gray = stopped (no instance)
        if (status === 'running') {
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.green'));
        } else if (status === 'paused') {
            // Instance exists but not running (SUSPENDED or TERMINATED state)
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.red'));
        } else if (status === 'stopped') {
            // No instance exists, only disk
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.gray'));
        } else if (status === 'unknown') {
            this.iconPath = new vscode.ThemeIcon('question', new vscode.ThemeColor('charts.yellow'));
        } else {
            this.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.gray'));
        }

        // Add context value for inline commands
        // GPU instances cannot be paused/suspended in GCP
        const hasGpu = instance?.hasGpu || false;

        if (status === 'running') {
            this.contextValue = hasGpu ? 'runningVMWithGPU' : 'runningVM';
        } else if (status === 'paused') {
            this.contextValue = 'pausedVM';
        } else {
            this.contextValue = 'stoppedVM';
        }
    }

    getDetails(): VMDetailItem[] {
        const details: VMDetailItem[] = [];

        // If VM is stopped
        if (this.status === 'stopped') {
            // If has assigned template, show full attributes like running/paused VMs
            if (this.assignedTemplate) {
                // Config field: Machine Type from template
                details.push(new VMDetailItem('Machine Type', this.assignedTemplate.machineType));

                // Read-only field: CPU Count (derived from machine type - using dummy data for now)
                details.push(new VMDetailItem('CPU Count', this.extractCPUCount(this.assignedTemplate.machineType), true));

                // Read-only field: Memory Size (derived from machine type - using dummy data for now)
                details.push(new VMDetailItem('Memory Size', this.extractMemorySize(this.assignedTemplate.machineType), true));

                // Config field: GPU info - show from template if present
                if (this.assignedTemplate.gpuCount && this.assignedTemplate.gpuCount > 0) {
                    details.push(new VMDetailItem('GPU Count', this.assignedTemplate.gpuCount.toString()));
                    details.push(new VMDetailItem('GPU Type', this.assignedTemplate.gpuType || 'N/A'));
                }

                // Disk fields
                details.push(new VMDetailItem('Disk Size', `${this.disk.sizeGb} GB`));
                details.push(new VMDetailItem('Zone', this.disk.zone));
                return details;
            }

            // Stopped VM without template - show only disk info
            details.push(new VMDetailItem('Zone', this.disk.zone));
            details.push(new VMDetailItem('Disk Size', `${this.disk.sizeGb} GB`));
            details.push(new VMDetailItem('Disk Type', this.disk.type));
            if (this.disk.sourceImage) {
                details.push(new VMDetailItem('Source Image', this.disk.sourceImage));
            }
            return details;
        }

        // For running/paused VMs, show config + read-only fields from instance
        if (this.instance) {
            // Config field: Machine Type
            details.push(new VMDetailItem('Machine Type', this.instance.machineType));

            // Read-only field: CPU Count (derived from machine type)
            details.push(new VMDetailItem('CPU Count', this.extractCPUCount(this.instance.machineType), true));

            // Read-only field: Memory Size (derived from machine type)
            details.push(new VMDetailItem('Memory Size', this.extractMemorySize(this.instance.machineType), true));

            // Disk fields
            details.push(new VMDetailItem('Disk Size', `${this.disk.sizeGb} GB`));
            details.push(new VMDetailItem('Zone', this.instance.zone));
        }

        return details;
    }

    private extractCPUCount(machineType: string): string {
        // Extract CPU count from machine type (e.g., n1-standard-4 -> 4 vCPUs)
        // This is a simplified extraction; in reality, you'd need a lookup table
        const match = machineType.match(/-(\d+)$/);
        if (match) {
            return `${match[1]} vCPUs`;
        }
        return 'Unknown';
    }

    private extractMemorySize(machineType: string): string {
        // Extract memory size from machine type (simplified)
        // In reality, you'd need a lookup table for each machine type
        const match = machineType.match(/-(\d+)$/);
        if (match) {
            const cpus = parseInt(match[1]);
            if (machineType.includes('standard')) {
                return `${cpus * 3.75} GB`;
            } else if (machineType.includes('highmem')) {
                return `${cpus * 6.5} GB`;
            } else if (machineType.includes('highcpu')) {
                return `${cpus * 0.9} GB`;
            }
        }
        return 'Unknown';
    }
}

export class VMDetailItem extends vscode.TreeItem {
    constructor(
        public readonly fieldLabel: string,
        public readonly fieldValue: string,
        public readonly isReadOnly: boolean = false
    ) {
        // Use label for the field name and description for the value
        // Format: "Label: Value" with read-only indicator if needed
        super(fieldLabel + ':', vscode.TreeItemCollapsibleState.None);

        // Put value in description (appears on the right, less prominent)
        this.description = isReadOnly ? `${fieldValue} (read-only)` : fieldValue;

        this.iconPath = new vscode.ThemeIcon(isReadOnly ? 'lock' : 'circle-small');
        this.contextValue = 'vmDetail';
    }
}

export class WelcomeItem extends vscode.TreeItem {
    constructor() {
        super('Click to set up Google Cloud credentials', vscode.TreeItemCollapsibleState.None);

        this.command = {
            command: 'gcevm.setupCredentials',
            title: 'Set up credentials'
        };

        this.iconPath = new vscode.ThemeIcon('key');
        this.tooltip = 'Configure your Google Cloud service account to view and manage VMs';
        this.contextValue = 'welcomeItem';
    }
}
