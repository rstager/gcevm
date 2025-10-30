import * as vscode from 'vscode';

export interface MachineTemplate {
    machineType: string;
    gpuType?: string;
    gpuCount?: number;
}

// Helper function to generate template name from fields
// Format: <machineType> or <machineType>:<gpuCount>X<gpuType>
export function generateTemplateName(template: MachineTemplate): string {
    if (template.gpuCount && template.gpuType) {
        return `${template.machineType}:${template.gpuCount}X${template.gpuType}`;
    }
    return template.machineType;
}

// Mutable template data
let MACHINE_TEMPLATES: MachineTemplate[] = [
    {
        machineType: 'n1-standard-1'
    },
    {
        machineType: 'n1-standard-2'
    },
    {
        machineType: 'n1-standard-4',
        gpuType: 'nvidia-tesla-t4',
        gpuCount: 1
    }
];

export class TemplateProvider implements vscode.TreeDataProvider<TemplateItem | TemplateDetailItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<TemplateItem | TemplateDetailItem | undefined | null | void> = new vscode.EventEmitter<TemplateItem | TemplateDetailItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<TemplateItem | TemplateDetailItem | undefined | null | void> = this._onDidChangeTreeData.event;

    constructor() {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    addTemplate(template: MachineTemplate): void {
        MACHINE_TEMPLATES.push(template);
        this.refresh();
    }

    updateTemplate(index: number, newTemplate: MachineTemplate): void {
        if (index >= 0 && index < MACHINE_TEMPLATES.length) {
            MACHINE_TEMPLATES[index] = newTemplate;
            this.refresh();
        }
    }

    deleteTemplate(index: number): void {
        if (index >= 0 && index < MACHINE_TEMPLATES.length) {
            MACHINE_TEMPLATES.splice(index, 1);
            this.refresh();
        }
    }

    getTemplateIndex(template: MachineTemplate): number {
        return MACHINE_TEMPLATES.findIndex(t =>
            t.machineType === template.machineType &&
            t.gpuType === template.gpuType &&
            t.gpuCount === template.gpuCount
        );
    }

    getTemplate(index: number): MachineTemplate | undefined {
        if (index >= 0 && index < MACHINE_TEMPLATES.length) {
            return MACHINE_TEMPLATES[index];
        }
        return undefined;
    }

    getTreeItem(element: TemplateItem | TemplateDetailItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TemplateItem | TemplateDetailItem): Thenable<(TemplateItem | TemplateDetailItem)[]> {
        if (!element) {
            // Root level - show templates
            const templateItems = MACHINE_TEMPLATES.map((template, index) => new TemplateItem(template, index));
            return Promise.resolve(templateItems);
        } else if (element instanceof TemplateItem) {
            // Expanded - show template details
            return Promise.resolve(element.getDetails());
        }
        return Promise.resolve([]);
    }
}

export class TemplateItem extends vscode.TreeItem {
    constructor(
        public readonly template: MachineTemplate,
        public readonly index: number
    ) {
        const name = generateTemplateName(template);
        super(name, vscode.TreeItemCollapsibleState.Collapsed);

        // Show GPU info as badge if present
        if (template.gpuType && template.gpuCount !== undefined) {
            this.tooltip = `${template.machineType} with ${template.gpuCount}x ${template.gpuType}`;
        } else {
            this.tooltip = template.machineType;
        }

        this.iconPath = new vscode.ThemeIcon('file-code', new vscode.ThemeColor('charts.purple'));
        this.contextValue = 'template';
    }

    getDetails(): TemplateDetailItem[] {
        console.log(`Getting details for template:`, this.template);
        const details: TemplateDetailItem[] = [
            new TemplateDetailItem('Machine Type', this.template.machineType)
        ];

        if (this.template.gpuCount !== undefined) {
            details.push(new TemplateDetailItem('GPU Count', this.template.gpuCount.toString()));
        }
        if (this.template.gpuType) {
            details.push(new TemplateDetailItem('GPU Type', this.template.gpuType));
        }

        return details;
    }
}

export class TemplateDetailItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly value: string
    ) {
        // Put everything in the label for better visibility
        super(`${label}: ${value}`, vscode.TreeItemCollapsibleState.None);
        this.iconPath = new vscode.ThemeIcon('circle-small');
        this.contextValue = 'templateDetail';
    }
}
