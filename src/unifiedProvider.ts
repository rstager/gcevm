import * as vscode from 'vscode';
import { GCEVMProvider, VMItem, VMDetailItem, WelcomeItem } from './gcevmProvider';
import { TemplateProvider, TemplateItem, TemplateDetailItem, MachineTemplate } from './templateProvider';

type TreeItem = VMItem | VMDetailItem | WelcomeItem | TemplateItem | TemplateDetailItem;

export class UnifiedProvider implements vscode.TreeDataProvider<TreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<TreeItem | undefined | null | void> = new vscode.EventEmitter<TreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<TreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private currentMode: 'vm' | 'template' = 'vm';
    private vmProvider: GCEVMProvider;
    private templateProvider: TemplateProvider;

    constructor(context: vscode.ExtensionContext) {
        this.vmProvider = new GCEVMProvider();
        this.templateProvider = new TemplateProvider(context);

        // Subscribe to provider changes
        this.vmProvider.onDidChangeTreeData(() => {
            this._onDidChangeTreeData.fire();
        });
        this.templateProvider.onDidChangeTreeData(() => {
            this._onDidChangeTreeData.fire();
        });
    }

    getTemplateProvider(): TemplateProvider {
        return this.templateProvider;
    }

    getVMProvider(): GCEVMProvider {
        return this.vmProvider;
    }

    async getRunningAndPausedCount(): Promise<number> {
        return await this.vmProvider.getRunningAndPausedCount();
    }

    switchToVMView(): void {
        this.currentMode = 'vm';
        this._onDidChangeTreeData.fire();
    }

    switchToTemplateView(): void {
        this.currentMode = 'template';
        this._onDidChangeTreeData.fire();
    }

    async refresh(fullScan: boolean = false): Promise<void> {
        if (this.currentMode === 'vm') {
            await this.vmProvider.refresh(fullScan);
        } else {
            this.templateProvider.refresh();
        }
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TreeItem): Thenable<TreeItem[]> {
        if (this.currentMode === 'vm') {
            return this.vmProvider.getChildren(element as VMItem | VMDetailItem | undefined);
        } else {
            return this.templateProvider.getChildren(element as TemplateItem | TemplateDetailItem | undefined);
        }
    }
}
