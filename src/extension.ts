// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from 'vscode';
import { UnifiedProvider } from './unifiedProvider';

type ViewMode = 'vm' | 'template';

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export function activate(context: vscode.ExtensionContext) {

	// Use the console to output diagnostic information (console.log) and errors (console.error)
	// This line of code will only be executed once when your extension is activated
	console.log('Congratulations, your extension "gcevm" is now active!');

	// Create unified provider
	const unifiedProvider = new UnifiedProvider();

	// Track current view mode
	let currentView: ViewMode = 'vm';

	// Set initial context before creating tree view
	vscode.commands.executeCommand('setContext', 'gcevm.currentView', currentView);

	// Create tree view with unified provider
	const treeView = vscode.window.createTreeView('gcevmView', {
		treeDataProvider: unifiedProvider
	});

	// Function to update badge with running and paused VM count
	function updateBadge() {
		const count = unifiedProvider.getRunningAndPausedCount();
		if (count > 0) {
			treeView.badge = {
				tooltip: `${count} running or paused VM${count > 1 ? 's' : ''}`,
				value: count
			};
		} else {
			treeView.badge = undefined;
		}
	}

	// Set initial badge
	updateBadge();

	// Update badge whenever tree data changes
	unifiedProvider.onDidChangeTreeData(() => {
		updateBadge();
	});

	// Function to switch view
	function switchToView(view: ViewMode) {
		currentView = view;
		vscode.commands.executeCommand('setContext', 'gcevm.currentView', view);

		// Switch the unified provider's mode
		if (view === 'vm') {
			unifiedProvider.switchToVMView();
		} else {
			unifiedProvider.switchToTemplateView();
		}
	}

	// Register view toggle commands
	const showVMViewCommand = vscode.commands.registerCommand('gcevm.showVMView', () => {
		console.log('Switching to VM view');
		switchToView('vm');
	});

	const showTemplateViewCommand = vscode.commands.registerCommand('gcevm.showTemplateView', () => {
		console.log('Switching to Template view');
		switchToView('template');
	});

	// Register refresh command
	const refreshCommand = vscode.commands.registerCommand('gcevm.refreshVMs', () => {
		vscode.window.showInformationMessage('Refreshing GCE VMs...');
		unifiedProvider.refresh();
	});

	// Register launch VM command
	const launchCommand = vscode.commands.registerCommand('gcevm.launchVM', (vmItem) => {
		if (vmItem && vmItem.vmName) {
			vscode.window.showInformationMessage(`Launching VM: ${vmItem.vmName}...`);
			// In real implementation, this would call GCE API to start the VM
			// For now, just show a message
			setTimeout(() => {
				vscode.window.showInformationMessage(`VM ${vmItem.vmName} launched successfully!`);
				unifiedProvider.refresh();
			}, 1000);
		}
	});

	// Register pause VM command
	const pauseCommand = vscode.commands.registerCommand('gcevm.pauseVM', (vmItem) => {
		if (vmItem && vmItem.vmName) {
			vscode.window.showInformationMessage(`Pausing VM: ${vmItem.vmName}...`);
			// In real implementation, this would call GCE API to suspend the VM
			setTimeout(() => {
				vscode.window.showInformationMessage(`VM ${vmItem.vmName} paused successfully!`);
				unifiedProvider.refresh();
			}, 1000);
		}
	});

	// Register stop VM command
	const stopCommand = vscode.commands.registerCommand('gcevm.stopVM', (vmItem) => {
		if (vmItem && vmItem.vmName) {
			vscode.window.showInformationMessage(`Stopping VM: ${vmItem.vmName}...`);
			// In real implementation, this would call GCE API to stop the VM
			setTimeout(() => {
				vscode.window.showInformationMessage(`VM ${vmItem.vmName} stopped successfully!`);
				unifiedProvider.refresh();
			}, 1000);
		}
	});

	// Register template management commands
	const addTemplateCommand = vscode.commands.registerCommand('gcevm.addTemplate', async () => {
		const templateProvider = unifiedProvider.getTemplateProvider();

		// Get machine type
		const machineType = await vscode.window.showQuickPick([
			'n1-standard-1',
			'n1-standard-2',
			'n1-standard-4',
			'n1-standard-8',
			'n1-standard-16',
			'n2-standard-2',
			'n2-standard-4',
			'n2-standard-8',
			'n2-highcpu-2',
			'n2-highcpu-4',
			'n2-highmem-2',
			'n2-highmem-4'
		], {
			placeHolder: 'Select machine type'
		});
		if (!machineType) { return; }

		// Ask if GPU is needed
		const needsGpu = await vscode.window.showQuickPick(['Yes', 'No'], {
			placeHolder: 'Does this configuration need a GPU?'
		});

		let gpuType: string | undefined;
		let gpuCount: number | undefined;

		if (needsGpu === 'Yes') {
			// Get GPU type
			gpuType = await vscode.window.showQuickPick([
				'nvidia-tesla-t4',
				'nvidia-tesla-p4',
				'nvidia-tesla-p100',
				'nvidia-tesla-v100',
				'nvidia-tesla-k80',
				'nvidia-tesla-a100'
			], {
				placeHolder: 'Select GPU type'
			});
			if (!gpuType) { return; }

			// Get GPU count
			const gpuCountStr = await vscode.window.showQuickPick(['1', '2', '4', '8'], {
				placeHolder: 'Select number of GPUs'
			});
			if (!gpuCountStr) { return; }
			gpuCount = parseInt(gpuCountStr);
		}

		// Add the template
		const newTemplate = {
			machineType,
			gpuType,
			gpuCount
		};
		templateProvider.addTemplate(newTemplate);

		// Import the helper to show the generated name
		const { generateTemplateName } = require('./templateProvider');
		const generatedName = generateTemplateName(newTemplate);
		vscode.window.showInformationMessage(`Template '${generatedName}' added successfully!`);
	});

	const editTemplateCommand = vscode.commands.registerCommand('gcevm.editTemplate', async (templateItem) => {
		if (!templateItem || !templateItem.template) { return; }

		const templateProvider = unifiedProvider.getTemplateProvider();
		const oldTemplate = templateItem.template;
		const templateIndex = templateItem.index;

		// Get machine type
		const machineType = await vscode.window.showQuickPick([
			'n1-standard-1',
			'n1-standard-2',
			'n1-standard-4',
			'n1-standard-8',
			'n1-standard-16',
			'n2-standard-2',
			'n2-standard-4',
			'n2-standard-8',
			'n2-highcpu-2',
			'n2-highcpu-4',
			'n2-highmem-2',
			'n2-highmem-4'
		], {
			placeHolder: 'Select machine type',
			title: `Editing template`
		});
		if (!machineType) { return; }

		// Ask if GPU is needed
		const needsGpu = await vscode.window.showQuickPick(['Yes', 'No'], {
			placeHolder: 'Does this configuration need a GPU?'
		});

		let gpuType: string | undefined;
		let gpuCount: number | undefined;

		if (needsGpu === 'Yes') {
			// Get GPU type
			gpuType = await vscode.window.showQuickPick([
				'nvidia-tesla-t4',
				'nvidia-tesla-p4',
				'nvidia-tesla-p100',
				'nvidia-tesla-v100',
				'nvidia-tesla-k80',
				'nvidia-tesla-a100'
			], {
				placeHolder: 'Select GPU type'
			});
			if (!gpuType) { return; }

			// Get GPU count
			const gpuCountStr = await vscode.window.showQuickPick(['1', '2', '4', '8'], {
				placeHolder: 'Select number of GPUs'
			});
			if (!gpuCountStr) { return; }
			gpuCount = parseInt(gpuCountStr);
		}

		// Update the template
		const updatedTemplate = {
			machineType,
			gpuType,
			gpuCount
		};
		templateProvider.updateTemplate(templateIndex, updatedTemplate);

		// Import the helper to show the generated name
		const { generateTemplateName } = require('./templateProvider');
		const generatedName = generateTemplateName(updatedTemplate);
		vscode.window.showInformationMessage(`Template updated to '${generatedName}'!`);
	});

	const deleteTemplateCommand = vscode.commands.registerCommand('gcevm.deleteTemplate', async (templateItem) => {
		if (!templateItem || !templateItem.template) { return; }

		const templateProvider = unifiedProvider.getTemplateProvider();
		const templateIndex = templateItem.index;

		// Import the helper to show the generated name
		const { generateTemplateName } = require('./templateProvider');
		const templateName = generateTemplateName(templateItem.template);

		// Confirm deletion
		const confirm = await vscode.window.showWarningMessage(
			`Are you sure you want to delete template '${templateName}'?`,
			{ modal: true },
			'Delete'
		);

		if (confirm === 'Delete') {
			templateProvider.deleteTemplate(templateIndex);
			vscode.window.showInformationMessage(`Template '${templateName}' deleted successfully!`);
		}
	});

	// Register assign template command
	const assignTemplateCommand = vscode.commands.registerCommand('gcevm.assignTemplate', async (vmItem) => {
		if (!vmItem || !vmItem.vmName) { return; }

		const templateProvider = unifiedProvider.getTemplateProvider();
		const vmProvider = unifiedProvider.getVMProvider();

		// Get all templates (only root level items)
		const allItems = await templateProvider.getChildren();
		// Filter to get only TemplateItems (not TemplateDetailItems)
		const { TemplateItem, generateTemplateName } = require('./templateProvider');
		const templates = allItems.filter(item => item instanceof TemplateItem) as Array<{template: any, index: number}>;

		if (templates.length === 0) {
			vscode.window.showWarningMessage('No templates available. Please create a template first.');
			return;
		}

		// Create QuickPick items with template names
		const templateItems = templates.map((item) => ({
			label: generateTemplateName(item.template),
			description: item.template.gpuType ? `${item.template.gpuCount}x ${item.template.gpuType}` : 'No GPU',
			index: item.index
		}));

		// Show template picker
		const selected = await vscode.window.showQuickPick(templateItems, {
			placeHolder: `Select a template to assign to ${vmItem.vmName}`
		});

		if (selected) {
			// Get the actual template object
			const template = templateProvider.getTemplate(selected.index);
			if (template) {
				vmProvider.assignTemplate(vmItem.vmName, template);
				vscode.window.showInformationMessage(`Template '${selected.label}' assigned to ${vmItem.vmName}`);
			}
		}
	});

	// The command has been defined in the package.json file
	// Now provide the implementation of the command with registerCommand
	// The commandId parameter must match the command field in package.json
	const disposable = vscode.commands.registerCommand('gcevm.helloWorld', () => {
		// The code you place here will be executed every time your command is executed
		// Display a message box to the user
		vscode.window.showInformationMessage('Hello World from gcevm!');
	});

	context.subscriptions.push(
		treeView,
		showVMViewCommand,
		showTemplateViewCommand,
		refreshCommand,
		launchCommand,
		pauseCommand,
		stopCommand,
		addTemplateCommand,
		editTemplateCommand,
		deleteTemplateCommand,
		assignTemplateCommand,
		disposable
	);
}

// This method is called when your extension is deactivated
export function deactivate() {}
