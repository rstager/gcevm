import * as vscode from 'vscode';

export interface MachineTemplate {
    machineType: string;
    gpuType?: string;
    gpuCount?: number;
    maxRunDuration?: string; // Format: "2h", "30m", "1d2h30m", etc. Empty = no limit
}

// Helper function to generate template name from fields
// Format: <machineType> or <machineType>:<gpuCount>X<gpuType>
export function generateTemplateName(template: MachineTemplate): string {
    if (template.gpuCount && template.gpuType) {
        return `${template.machineType}:${template.gpuCount}X${template.gpuType}`;
    }
    return template.machineType;
}

// Default templates - used when no saved templates exist
const DEFAULT_TEMPLATES: MachineTemplate[] = [
    // General purpose - no GPU
    { machineType: 'n1-standard-1' },
    { machineType: 'n1-standard-2' },
    { machineType: 'n1-standard-4' },
    { machineType: 'n1-standard-8' },

    // High CPU - no GPU
    { machineType: 'n2-highcpu-4' },
    { machineType: 'n2-highcpu-8' },

    // High memory - no GPU
    { machineType: 'n2-highmem-4' },
    { machineType: 'n2-highmem-8' },

    // GPU instances - T4 (good for ML inference)
    { machineType: 'n1-standard-4', gpuType: 'nvidia-tesla-t4', gpuCount: 1 },
    { machineType: 'n1-standard-8', gpuType: 'nvidia-tesla-t4', gpuCount: 1 },

    // GPU instances - V100 (good for ML training)
    { machineType: 'n1-standard-8', gpuType: 'nvidia-tesla-v100', gpuCount: 1 },
    { machineType: 'n1-standard-16', gpuType: 'nvidia-tesla-v100', gpuCount: 2 },
];

export class TemplateProvider implements vscode.TreeDataProvider<TemplateItem | TemplateDetailItem> {
    private static readonly STORAGE_KEY = 'gcevm.machineTemplates';
    private _onDidChangeTreeData: vscode.EventEmitter<TemplateItem | TemplateDetailItem | undefined | null | void> = new vscode.EventEmitter<TemplateItem | TemplateDetailItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<TemplateItem | TemplateDetailItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private context: vscode.ExtensionContext;
    private templates: MachineTemplate[] = [];

    constructor(context: vscode.ExtensionContext) {
        this.context = context;
        this.loadTemplates();
    }

    /**
     * Load templates from persistent storage or use defaults
     */
    private loadTemplates(): void {
        const stored = this.context.globalState.get<MachineTemplate[]>(TemplateProvider.STORAGE_KEY);
        if (stored && stored.length > 0) {
            this.templates = stored;
            console.log(`TemplateProvider: Loaded ${this.templates.length} templates from storage`);
        } else {
            // No saved templates, use defaults
            this.templates = [...DEFAULT_TEMPLATES];
            this.saveTemplates();
            console.log(`TemplateProvider: Initialized with ${this.templates.length} default templates`);
        }
    }

    /**
     * Save templates to persistent storage
     */
    private saveTemplates(): void {
        this.context.globalState.update(TemplateProvider.STORAGE_KEY, this.templates);
        console.log(`TemplateProvider: Saved ${this.templates.length} templates to storage`);
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    addTemplate(template: MachineTemplate): void {
        this.templates.push(template);
        this.saveTemplates();
        this.refresh();
    }

    updateTemplate(index: number, newTemplate: MachineTemplate): void {
        if (index >= 0 && index < this.templates.length) {
            this.templates[index] = newTemplate;
            this.saveTemplates();
            this.refresh();
        }
    }

    deleteTemplate(index: number): void {
        if (index >= 0 && index < this.templates.length) {
            this.templates.splice(index, 1);
            this.saveTemplates();
            this.refresh();
        }
    }

    getTemplateIndex(template: MachineTemplate): number {
        return this.templates.findIndex(t =>
            t.machineType === template.machineType &&
            t.gpuType === template.gpuType &&
            t.gpuCount === template.gpuCount
        );
    }

    getTemplate(index: number): MachineTemplate | undefined {
        if (index >= 0 && index < this.templates.length) {
            return this.templates[index];
        }
        return undefined;
    }

    getTreeItem(element: TemplateItem | TemplateDetailItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TemplateItem | TemplateDetailItem): Thenable<(TemplateItem | TemplateDetailItem)[]> {
        if (!element) {
            // Root level - show templates
            const templateItems = this.templates.map((template, index) => new TemplateItem(template, index));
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
        if (this.template.maxRunDuration) {
            details.push(new TemplateDetailItem('Max Run Duration', this.template.maxRunDuration));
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
