import * as vscode from 'vscode';
import { MachineTemplate, generateTemplateName } from './templateProvider';
import { gceService, GCEDisk, GCEInstance } from './gceService';

// VM status type - maps to GCE status values
// running = VM instance is running (green dot)
// stopped = No VM instance exists, only disk (gray dot)
// starting = VM is being created or started (yellow dot)
// stopping = VM is being stopped/deleted (orange dot)
type VMStatus = 'running' | 'stopped' | 'starting' | 'stopping' | 'unknown';

// Storage for template assignments to stopped VMs
// Maps VM name to template
const VM_TEMPLATE_ASSIGNMENTS = new Map<string, MachineTemplate>();

// Storage for transitional states (starting/stopping)
// Maps VM name to transitional status
const VM_TRANSITIONAL_STATES = new Map<string, 'starting' | 'stopping'>();

export class GCEVMProvider implements vscode.TreeDataProvider<VMItem | VMDetailItem | WelcomeItem | LoadingItem> {
    private static readonly ASSIGNMENTS_KEY = 'gcevm.templateAssignments';
    private _onDidChangeTreeData: vscode.EventEmitter<VMItem | VMDetailItem | WelcomeItem | LoadingItem | undefined | null | void> = new vscode.EventEmitter<VMItem | VMDetailItem | WelcomeItem | LoadingItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<VMItem | VMDetailItem | WelcomeItem | LoadingItem | undefined | null | void> = this._onDidChangeTreeData.event;
    private disksCache: GCEDisk[] = [];
    private instancesCache: Map<string, GCEInstance> = new Map();
    private hasCredentials: boolean = false;
    private context: vscode.ExtensionContext;
    private isLoading: boolean = false;

    constructor(context: vscode.ExtensionContext) {
        this.context = context;
        this.loadTemplateAssignments();
    }

    /**
     * Load template assignments from persistent storage
     */
    private loadTemplateAssignments(): void {
        const stored = this.context.globalState.get<Record<string, MachineTemplate>>(GCEVMProvider.ASSIGNMENTS_KEY);
        if (stored) {
            VM_TEMPLATE_ASSIGNMENTS.clear();
            Object.entries(stored).forEach(([vmName, template]) => {
                VM_TEMPLATE_ASSIGNMENTS.set(vmName, template);
            });
            console.log(`GCEVMProvider: Loaded ${VM_TEMPLATE_ASSIGNMENTS.size} template assignments from storage`);
        }
    }

    /**
     * Save template assignments to persistent storage
     */
    private saveTemplateAssignments(): void {
        const obj: Record<string, MachineTemplate> = {};
        VM_TEMPLATE_ASSIGNMENTS.forEach((template, vmName) => {
            obj[vmName] = template;
        });
        this.context.globalState.update(GCEVMProvider.ASSIGNMENTS_KEY, obj);
        console.log(`GCEVMProvider: Saved ${VM_TEMPLATE_ASSIGNMENTS.size} template assignments to storage`);
    }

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
        this.saveTemplateAssignments();
        this._onDidChangeTreeData.fire();
    }

    getAssignedTemplate(vmName: string): MachineTemplate | undefined {
        return VM_TEMPLATE_ASSIGNMENTS.get(vmName);
    }

    async getRunningCount(): Promise<number> {
        // Ensure we have instance data
        await this.loadDisksAndInstances();

        let count = 0;
        this.instancesCache.forEach((instance) => {
            if (instance.status === 'RUNNING') {
                count++;
            }
        });
        return count;
    }

    setTransitionalState(vmName: string, state: 'starting' | 'stopping'): void {
        VM_TRANSITIONAL_STATES.set(vmName, state);
        this._onDidChangeTreeData.fire();
    }

    clearTransitionalState(vmName: string): void {
        VM_TRANSITIONAL_STATES.delete(vmName);
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: VMItem | VMDetailItem | WelcomeItem | LoadingItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: VMItem | VMDetailItem | WelcomeItem | LoadingItem): Promise<(VMItem | VMDetailItem | WelcomeItem | LoadingItem)[]> {
        console.log('GCEVMProvider.getChildren called, element:', element?.label || 'root');

        if (!element) {
            // Check if credentials are set up
            if (!this.hasCredentials) {
                console.log('GCEVMProvider: No credentials, showing welcome message');
                return [new WelcomeItem()];
            }

            // Show loading message while connecting to GCE
            if (this.isLoading) {
                console.log('GCEVMProvider: Loading in progress, showing loading message');
                return [new LoadingItem()];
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
                const status = this.mapGCEStatus(instance?.status, disk.name);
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

        // Set loading flag and notify UI
        this.isLoading = true;
        this._onDidChangeTreeData.fire();

        console.log('GCEVMProvider.loadDisksAndInstances: Checking GCE service initialization...');
        if (!gceService.isInitialized()) {
            console.log('GCEVMProvider.loadDisksAndInstances: GCE service not initialized, initializing now...');
            try {
                const initialized = await gceService.initialize();
                if (!initialized) {
                    console.error('GCEVMProvider.loadDisksAndInstances: GCE service initialization failed');
                    this.isLoading = false;
                    this._onDidChangeTreeData.fire();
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
                this.isLoading = false;
                this._onDidChangeTreeData.fire();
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
            // Load all disks silently (no progress notification)
            console.log('GCEVMProvider.loadDisksAndInstances: Fetching disks from GCE...');
            this.disksCache = await gceService.listAllDisks();
            console.log(`GCEVMProvider.loadDisksAndInstances: Retrieved ${this.disksCache.length} disks`);

            // For each disk, check if there's a VM with the same name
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
            console.log('GCEVMProvider.loadDisksAndInstances: Completed successfully');
        } catch (error) {
            console.error('GCEVMProvider.loadDisksAndInstances: Error:', error);
            vscode.window.showErrorMessage(`Failed to load VMs: ${error}`);
        } finally {
            // Clear loading flag and refresh UI
            this.isLoading = false;
            this._onDidChangeTreeData.fire();
        }
    }

    private mapGCEStatus(gceStatus?: string, vmName?: string): VMStatus {
        // Check for transitional state first
        if (vmName && VM_TRANSITIONAL_STATES.has(vmName)) {
            return VM_TRANSITIONAL_STATES.get(vmName)!;
        }

        if (!gceStatus) {
            // No instance exists at all - only disk
            return 'stopped';
        }

        // Map GCE status to our simplified status
        // We only have two states now:
        // - stopped = no VM instance exists (only disk) - handled above
        // - running = VM instance is RUNNING
        // - starting = VM is being created or started
        // - stopping = VM is being stopped/deleted
        // - TERMINATED/SUSPENDED instances should not exist anymore since we delete on preemption
        //   but if they do, treat them as stopped (will need manual cleanup)
        switch (gceStatus.toUpperCase()) {
            case 'RUNNING':
                return 'running';
            case 'PROVISIONING':
            case 'STAGING':
            case 'REPAIRING':
                // Instance is starting up
                return 'starting';
            case 'SUSPENDED':
            case 'TERMINATED':
            case 'STOPPED':
            case 'STOPPING':
                // These shouldn't normally exist but treat as stopped
                // The instance will need to be manually deleted
                console.warn(`Instance in unexpected state: ${gceStatus}. Treating as stopped.`);
                return 'stopped';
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

        // Description always just shows status
        this.description = status;

        // Set icon based on status
        // green = running (VM instance is running)
        // gray = stopped (no VM instance, only disk)
        // yellow = starting (VM is being created/started)
        // orange = stopping (VM is being stopped/deleted)
        if (status === 'running') {
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.green'));
        } else if (status === 'stopped') {
            // No instance exists, only disk
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.gray'));
        } else if (status === 'starting') {
            this.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.yellow'));
        } else if (status === 'stopping') {
            this.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.orange'));
        } else if (status === 'unknown') {
            this.iconPath = new vscode.ThemeIcon('question', new vscode.ThemeColor('charts.yellow'));
        } else {
            this.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.gray'));
        }

        // Add context value for inline commands
        // starting/stopping states have no buttons (disabled)
        if (status === 'running') {
            this.contextValue = 'runningVM';
        } else if (status === 'starting' || status === 'stopping') {
            this.contextValue = 'transitionalVM';
        } else {
            this.contextValue = 'stoppedVM';
        }
    }

    getDetails(): VMDetailItem[] {
        const details: VMDetailItem[] = [];

        // If VM is stopped (no instance exists)
        if (this.status === 'stopped') {
            // If has assigned template, show full attributes like running VMs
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
            return details;
        }

        // For running VMs, show config + read-only fields from instance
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

export class LoadingItem extends vscode.TreeItem {
    constructor() {
        super('Connecting to GCE. This may take some time...', vscode.TreeItemCollapsibleState.None);

        this.iconPath = new vscode.ThemeIcon('sync~spin');
        this.tooltip = 'Loading VM data from Google Cloud';
        this.contextValue = 'loadingItem';
    }
}
