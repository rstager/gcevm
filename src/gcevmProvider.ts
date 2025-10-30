import * as vscode from 'vscode';
import { MachineTemplate, generateTemplateName } from './templateProvider';

// Dummy data representing available disks
const AVAILABLE_DISKS = [
    'dev-server-001',
    'staging-web-app',
    'prod-database',
    'test-environment',
    'backup-server'
];

// VM status type
type VMStatus = 'running' | 'stopped' | 'paused';

// Dummy data representing VM statuses
// In real implementation, this would come from GCE API
const VM_STATUSES = new Map<string, VMStatus>([
    ['dev-server-001', 'running'],
    ['prod-database', 'running'],
    ['staging-web-app', 'paused'],
    ['test-environment', 'stopped'],
    ['backup-server', 'stopped']
]);

// Storage for template assignments to stopped VMs
// Maps VM name to template
const VM_TEMPLATE_ASSIGNMENTS = new Map<string, MachineTemplate>([
    // Add some dummy test data - one stopped VM with a template assigned
    ['test-environment', { machineType: 'n1-standard-4', gpuType: 'nvidia-tesla-t4', gpuCount: 1 }]
]);

export class GCEVMProvider implements vscode.TreeDataProvider<VMItem | VMDetailItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<VMItem | VMDetailItem | undefined | null | void> = new vscode.EventEmitter<VMItem | VMDetailItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<VMItem | VMDetailItem | undefined | null | void> = this._onDidChangeTreeData.event;

    constructor() {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    assignTemplate(vmName: string, template: MachineTemplate): void {
        VM_TEMPLATE_ASSIGNMENTS.set(vmName, template);
        this.refresh();
    }

    getAssignedTemplate(vmName: string): MachineTemplate | undefined {
        return VM_TEMPLATE_ASSIGNMENTS.get(vmName);
    }

    getRunningAndPausedCount(): number {
        let count = 0;
        VM_STATUSES.forEach((status) => {
            if (status === 'running' || status === 'paused') {
                count++;
            }
        });
        return count;
    }

    getTreeItem(element: VMItem | VMDetailItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: VMItem | VMDetailItem): Thenable<(VMItem | VMDetailItem)[]> {
        if (!element) {
            // Root level - show VMs based on available disks
            const vmItems = AVAILABLE_DISKS.map(diskName => {
                const status = VM_STATUSES.get(diskName) || 'stopped';
                const assignedTemplate = VM_TEMPLATE_ASSIGNMENTS.get(diskName);
                return new VMItem(diskName, status, assignedTemplate);
            });
            return Promise.resolve(vmItems);
        } else if (element instanceof VMItem) {
            // VM expanded - show details
            return Promise.resolve(element.getDetails());
        }
        return Promise.resolve([]);
    }
}

export class VMItem extends vscode.TreeItem {
    constructor(
        public readonly vmName: string,
        public readonly status: VMStatus,
        public readonly assignedTemplate?: MachineTemplate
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
        if (status === 'running') {
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.green'));
        } else if (status === 'paused') {
            this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.red'));
        } else {
            this.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.gray'));
        }

        // Add context value for inline commands
        if (status === 'running') {
            this.contextValue = 'runningVM';
        } else if (status === 'paused') {
            this.contextValue = 'pausedVM';
        } else {
            this.contextValue = 'stoppedVM';
        }
    }

    getDetails(): VMDetailItem[] {
        // Dummy details for the expanded VM
        // In real implementation, this would come from:
        // - Config fields: machine type, GPU count, GPU type (from the config used to launch)
        // - Disk fields: zone, disk size (from the disk)
        // - Read-only derived fields: CPU count, memory size (computed from machine type)
        console.log(`Getting details for VM: ${this.vmName}, status: ${this.status}`);
        const details: VMDetailItem[] = [];

        // If VM is stopped
        if (this.status === 'stopped') {
            // If has assigned template, show full attributes like running/paused VMs
            if (this.assignedTemplate) {
                // Config field: Machine Type from template
                details.push(new VMDetailItem('Machine Type', this.assignedTemplate.machineType));

                // Read-only field: CPU Count (derived from machine type - using dummy data)
                details.push(new VMDetailItem('CPU Count', '2', true));

                // Read-only field: Memory Size (derived from machine type - using dummy data)
                details.push(new VMDetailItem('Memory Size', '7.5 GB', true));

                // Config field: GPU info - show from template if present
                if (this.assignedTemplate.gpuCount && this.assignedTemplate.gpuCount > 0) {
                    details.push(new VMDetailItem('GPU Count', this.assignedTemplate.gpuCount.toString()));
                    details.push(new VMDetailItem('GPU Type', this.assignedTemplate.gpuType || 'N/A'));
                }

                // Disk fields
                details.push(new VMDetailItem('Disk Size', '50 GB'));
                details.push(new VMDetailItem('Zone', 'us-central1-a'));
                return details;
            }

            // Stopped VM without template - show only disk info
            details.push(new VMDetailItem('Zone', 'us-central1-a'));
            details.push(new VMDetailItem('Disk Size', '50 GB'));
            return details;
        }

        // For running/paused VMs, show config + read-only fields
        // Config field: Machine Type (dummy data)
        details.push(new VMDetailItem('Machine Type', 'n1-standard-2'));

        // Read-only field: CPU Count (derived from machine type)
        details.push(new VMDetailItem('CPU Count', '2', true));

        // Read-only field: Memory Size (derived from machine type)
        details.push(new VMDetailItem('Memory Size', '7.5 GB', true));

        // Config field: GPU info - only show if GPU count > 0
        const gpuCount = this.vmName === 'dev-server-001' ? 1 : 0; // Dummy data
        if (gpuCount > 0) {
            details.push(new VMDetailItem('GPU Count', gpuCount.toString()));
            details.push(new VMDetailItem('GPU Type', 'nvidia-tesla-t4'));
        }

        // Disk fields
        details.push(new VMDetailItem('Disk Size', '50 GB'));
        details.push(new VMDetailItem('Zone', 'us-central1-a'));

        return details;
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
