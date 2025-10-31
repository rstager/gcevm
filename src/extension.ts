// The module 'vscode' contains the VS Code extensibility API
// Import the module and reference it with the alias vscode in your code below
import * as vscode from 'vscode';
import { UnifiedProvider } from './unifiedProvider';
import { gceService } from './gceService';
import { SimpleAuthService } from './simpleAuthService';

type ViewMode = 'vm' | 'template';

// This method is called when your extension is activated
// Your extension is activated the very first time the command is executed
export async function activate(context: vscode.ExtensionContext) {

	console.log('=== GCE VM Extension Activation Starting ===');

	try {
		// Create simple auth service (service account based)
		console.log('Step 1: Creating simple auth service...');
		const simpleAuthService = new SimpleAuthService(context);
		console.log('Step 1: Simple auth service created');

		// Set up credentials in GCE service if available (must await to ensure file is written)
		await setupGCECredentials(simpleAuthService);

		// Check if project ID is configured, if not prompt the user
		console.log('Step 2: Checking for project ID configuration...');
		checkAndPromptForProjectId().catch(err => {
			console.error('Error checking project ID:', err);
		});

		// Create unified provider
		console.log('Step 3: Creating unified provider...');
		const unifiedProvider = new UnifiedProvider(context);
		console.log('Step 3: Unified provider created successfully');

		// Check credentials and update VM provider state
		console.log('Step 3.5: Checking credentials state...');
		const hasCredentials = await simpleAuthService.hasCredentials();
		const vmProvider = unifiedProvider.getVMProvider();
		vmProvider.setHasCredentials(hasCredentials);
		console.log(`Step 3.5: Credentials state set to: ${hasCredentials}`);

		// Auto-prompt for credentials if not set up
		if (!hasCredentials) {
			console.log('Step 3.6: No credentials found, prompting user...');
			setTimeout(async () => {
				const result = await vscode.window.showInformationMessage(
					'🔐 Set up Google Cloud credentials to view your VMs',
					'Set Up Now',
					'Later'
				);
				if (result === 'Set Up Now') {
					await vscode.commands.executeCommand('gcevm.setupCredentials');
				}
			}, 1000); // Delay to allow extension to fully activate
		}

		// Track current view mode
		let currentView: ViewMode = 'vm';

		// Set initial context before creating tree view
		console.log('Step 3: Setting initial context...');
		vscode.commands.executeCommand('setContext', 'gcevm.currentView', currentView);

		// Create tree view with unified provider
		console.log('Step 4: Creating tree view...');
		const treeView = vscode.window.createTreeView('gcevmView', {
			treeDataProvider: unifiedProvider
		});
		console.log('Step 4: Tree view created successfully');

		// Function to update badge with running and paused VM count
		async function updateBadge() {
			try {
				const count = await unifiedProvider.getRunningAndPausedCount();
				if (count > 0) {
					treeView.badge = {
						tooltip: `${count} running or paused VM${count > 1 ? 's' : ''}`,
						value: count
					};
				} else {
					treeView.badge = undefined;
				}
			} catch (error) {
				console.error('Error updating badge:', error);
			}
		}

		// Set initial badge
		console.log('Step 5: Setting initial badge...');
		updateBadge().catch(err => console.error('Error in initial badge update:', err));

		// Update badge whenever tree data changes
		unifiedProvider.onDidChangeTreeData(() => {
			updateBadge().catch(err => console.error('Error in badge update:', err));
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

	// Register refresh command (quick status update only)
	const refreshCommand = vscode.commands.registerCommand('gcevm.refreshVMs', async () => {
		await unifiedProvider.refresh(false); // false = quick refresh (status only, no disk scan)
	});

	// Register launch VM command
	const launchCommand = vscode.commands.registerCommand('gcevm.launchVM', async (vmItem) => {
		if (vmItem && vmItem.vmName) {
			const zone = vmItem.disk?.zone || vmItem.instance?.zone;

			try {
				// Check if instance already exists
				if (vmItem.instance) {
					// Instance exists, just start it
					vscode.window.showInformationMessage(`Starting VM: ${vmItem.vmName}...`);
					const success = await gceService.startInstance(vmItem.vmName, zone);
					if (success) {
						vscode.window.showInformationMessage(`VM ${vmItem.vmName} started successfully!`);
						await unifiedProvider.refresh();
					} else {
						vscode.window.showErrorMessage(`Failed to start VM ${vmItem.vmName}`);
					}
				} else {
					// No instance exists, need to create one with template
					const template = vmItem.assignedTemplate;
					if (!template) {
						vscode.window.showErrorMessage(`Cannot launch ${vmItem.vmName}: No template assigned. Please assign a template first.`);
						return;
					}

					vscode.window.showInformationMessage(`Creating and launching VM: ${vmItem.vmName}...`);
					const success = await gceService.createInstance(
						vmItem.vmName,
						vmItem.disk.name,
						template.machineType,
						zone,
						template.gpuType,
						template.gpuCount
					);

					if (success) {
						vscode.window.showInformationMessage(`VM ${vmItem.vmName} created and launched successfully!`);
						await unifiedProvider.refresh();
					} else {
						vscode.window.showErrorMessage(`Failed to create VM ${vmItem.vmName}`);
					}
				}
			} catch (error) {
				vscode.window.showErrorMessage(`Error launching VM ${vmItem.vmName}: ${error}`);
			}
		}
	});

	// Register pause VM command
	// Pause = suspend (non-GPU) or stop (GPU) the instance
	// Result: Instance still exists but in SUSPENDED or TERMINATED state
	const pauseCommand = vscode.commands.registerCommand('gcevm.pauseVM', async (vmItem) => {
		if (vmItem && vmItem.vmName) {
			const zone = vmItem.disk?.zone || vmItem.instance?.zone;
			const hasGpu = vmItem.instance?.hasGpu || false;

			// GPU instances must use stop (TERMINATED), non-GPU can use suspend (SUSPENDED)
			if (hasGpu) {
				vscode.window.showInformationMessage(`Pausing VM: ${vmItem.vmName} (stopping GPU instance)...`);
				try {
					const success = await gceService.stopInstance(vmItem.vmName, zone);
					if (success) {
						vscode.window.showInformationMessage(`VM ${vmItem.vmName} paused successfully!`);
						await unifiedProvider.refresh();
					} else {
						vscode.window.showErrorMessage(`Failed to pause VM ${vmItem.vmName}`);
					}
				} catch (error) {
					vscode.window.showErrorMessage(`Error pausing VM ${vmItem.vmName}: ${error}`);
				}
			} else {
				vscode.window.showInformationMessage(`Pausing VM: ${vmItem.vmName} (suspending)...`);
				try {
					const success = await gceService.suspendInstance(vmItem.vmName, zone);
					if (success) {
						vscode.window.showInformationMessage(`VM ${vmItem.vmName} paused successfully!`);
						await unifiedProvider.refresh();
					} else {
						vscode.window.showErrorMessage(`Failed to pause VM ${vmItem.vmName}`);
					}
				} catch (error) {
					vscode.window.showErrorMessage(`Error pausing VM ${vmItem.vmName}: ${error}`);
				}
			}
		}
	});

	// Register stop VM command
	// Stop = delete the instance completely (leaves only the disk)
	const stopCommand = vscode.commands.registerCommand('gcevm.stopVM', async (vmItem) => {
		if (vmItem && vmItem.vmName) {
			const zone = vmItem.disk?.zone || vmItem.instance?.zone;

			vscode.window.showInformationMessage(`Stopping VM: ${vmItem.vmName}...`);

			try {
				const success = await gceService.deleteInstance(vmItem.vmName, zone);
				if (success) {
					vscode.window.showInformationMessage(`VM ${vmItem.vmName} stopped successfully!`);
					await unifiedProvider.refresh();
				} else {
					vscode.window.showErrorMessage(`Failed to stop VM ${vmItem.vmName}`);
				}
			} catch (error) {
				vscode.window.showErrorMessage(`Error stopping VM ${vmItem.vmName}: ${error}`);
			}
		}
	});

	// Register template management commands
	const addTemplateCommand = vscode.commands.registerCommand('gcevm.addTemplate', async () => {
		const templateProvider = unifiedProvider.getTemplateProvider();

		// Fetch available machine types from GCE
		const machineTypes = await gceService.getMachineTypes();
		if (machineTypes.length === 0) {
			vscode.window.showErrorMessage('Failed to fetch machine types from GCE. Please check your connection and credentials.');
			return;
		}

		// Show QuickPick with filtering enabled
		const machineType = await vscode.window.showQuickPick(machineTypes, {
			placeHolder: 'Type to filter and select machine type',
			matchOnDescription: true,
			matchOnDetail: true
		});
		if (!machineType) { return; }

		// Ask if GPU is needed
		const needsGpu = await vscode.window.showQuickPick(['Yes', 'No'], {
			placeHolder: 'Does this configuration need a GPU?'
		});

		let gpuType: string | undefined;
		let gpuCount: number | undefined;

		if (needsGpu === 'Yes') {
			// Fetch available GPU types from GCE
			const gpuTypes = await gceService.getGPUTypes();
			if (gpuTypes.length === 0) {
				vscode.window.showErrorMessage('Failed to fetch GPU types from GCE. Please check your zone configuration.');
				return;
			}

			// Show QuickPick with filtering enabled
			gpuType = await vscode.window.showQuickPick(gpuTypes, {
				placeHolder: 'Type to filter and select GPU type',
				matchOnDescription: true,
				matchOnDetail: true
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

		// Fetch available machine types from GCE
		const machineTypes = await gceService.getMachineTypes();
		if (machineTypes.length === 0) {
			vscode.window.showErrorMessage('Failed to fetch machine types from GCE. Please check your connection and credentials.');
			return;
		}

		// Show QuickPick with filtering enabled
		const machineType = await vscode.window.showQuickPick(machineTypes, {
			placeHolder: 'Type to filter and select machine type',
			title: 'Editing template',
			matchOnDescription: true,
			matchOnDetail: true
		});
		if (!machineType) { return; }

		// Ask if GPU is needed
		const needsGpu = await vscode.window.showQuickPick(['Yes', 'No'], {
			placeHolder: 'Does this configuration need a GPU?'
		});

		let gpuType: string | undefined;
		let gpuCount: number | undefined;

		if (needsGpu === 'Yes') {
			// Fetch available GPU types from GCE
			const gpuTypes = await gceService.getGPUTypes();
			if (gpuTypes.length === 0) {
				vscode.window.showErrorMessage('Failed to fetch GPU types from GCE. Please check your zone configuration.');
				return;
			}

			// Show QuickPick with filtering enabled
			gpuType = await vscode.window.showQuickPick(gpuTypes, {
				placeHolder: 'Type to filter and select GPU type',
				matchOnDescription: true,
				matchOnDetail: true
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

	// Register setup credentials command
	const setupCredentialsCommand = vscode.commands.registerCommand('gcevm.setupCredentials', async () => {
		console.log('Setup credentials command triggered');
		const success = await simpleAuthService.setupCredentials();
		if (success) {
			// Set up the key file path in environment
			await setupGCECredentials(simpleAuthService);
			// Reinitialize GCE service with new credentials
			await gceService.reinitialize();
			// Update credentials state in VM provider
			vmProvider.setHasCredentials(true);
			// Refresh the VM list after setting up credentials (full scan on first setup)
			await unifiedProvider.refresh(true);
		}
	});

	// Register clear credentials command
	const clearCredentialsCommand = vscode.commands.registerCommand('gcevm.clearCredentials', async () => {
		console.log('Clear credentials command triggered');
		await simpleAuthService.clearCredentials();
		// Update credentials state in VM provider
		vmProvider.setHasCredentials(false);
		// Refresh to show empty state
		await unifiedProvider.refresh();
	});

	// Register settings panel command
	const openSettingsCommand = vscode.commands.registerCommand('gcevm.openSettings', async () => {
		const panel = vscode.window.createWebviewPanel(
			'gcevmSettings',
			'GCE VM Manager Settings',
			vscode.ViewColumn.One,
			{
				enableScripts: true,
				retainContextWhenHidden: true
			}
		);

		// Get current settings
		const config = vscode.workspace.getConfiguration('gcevm');
		const projectId = config.get<string>('projectId') || '';
		const defaultZone = config.get<string>('defaultZone') || 'us-west1-b';
		const hasCredentials = await simpleAuthService.hasCredentials();

		panel.webview.html = getSettingsHtml(projectId, defaultZone, hasCredentials);

		// Handle messages from the webview
		panel.webview.onDidReceiveMessage(
			async message => {
				switch (message.command) {
					case 'saveProjectId':
						await config.update('projectId', message.projectId, vscode.ConfigurationTarget.Global);
						vscode.window.showInformationMessage(`Project ID updated to: ${message.projectId}`);
						// Reinitialize GCE service
						await gceService.reinitialize();
						break;
					case 'saveZone':
						await config.update('defaultZone', message.zone, vscode.ConfigurationTarget.Global);
						vscode.window.showInformationMessage(`Default zone updated to: ${message.zone}`);
						// Reinitialize GCE service
						await gceService.reinitialize();
						break;
					case 'uploadCredentials':
						const success = await simpleAuthService.setupCredentials();
						if (success) {
							await setupGCECredentials(simpleAuthService);
							await gceService.reinitialize();
							vmProvider.setHasCredentials(true);
							vscode.window.showInformationMessage('Credentials updated successfully!');
							// Update webview
							panel.webview.postMessage({ command: 'credentialsUpdated' });
						}
						break;
					case 'clearCredentials':
						await simpleAuthService.clearCredentials();
						vmProvider.setHasCredentials(false);
						vscode.window.showInformationMessage('Credentials cleared!');
						// Update webview
						panel.webview.postMessage({ command: 'credentialsCleared' });
						break;
					case 'fullScan':
						vscode.window.showInformationMessage('Starting full disk scan...');
						await unifiedProvider.refresh(true); // true = full scan
						vscode.window.showInformationMessage('Full disk scan complete!');
						break;
				}
			},
			undefined,
			context.subscriptions
		);
	});

	// Register full scan command
	const fullScanCommand = vscode.commands.registerCommand('gcevm.fullScan', async () => {
		vscode.window.showInformationMessage('Starting full disk scan...');
		await unifiedProvider.refresh(true); // true = full scan
		vscode.window.showInformationMessage('Full disk scan complete!');
	});

	// The command has been defined in the package.json file
	// Now provide the implementation of the command with registerCommand
	// The commandId parameter must match the command field in package.json
	const disposable = vscode.commands.registerCommand('gcevm.helloWorld', () => {
		// The code you place here will be executed every time your command is executed
		// Display a message box to the user
		vscode.window.showInformationMessage('Hello World from gcevm!');
	});

		console.log('Step 6: Registering extension subscriptions...');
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
			setupCredentialsCommand,
			clearCredentialsCommand,
			openSettingsCommand,
			fullScanCommand,
			disposable
		);

		console.log('=== GCE VM Extension Activation Completed Successfully ===');
		vscode.window.showInformationMessage('GCE VM Manager extension activated!');

	} catch (error) {
		console.error('=== GCE VM Extension Activation FAILED ===');
		console.error('Activation error:', error);
		vscode.window.showErrorMessage(`GCE VM Manager failed to activate: ${error}`);
		throw error;
	}
}

// Helper function to set up GCE credentials from stored key
async function setupGCECredentials(simpleAuthService: SimpleAuthService) {
	const hasCredentials = await simpleAuthService.hasCredentials();

	if (hasCredentials) {
		const credentialsJson = await simpleAuthService.getCredentials();
		if (credentialsJson) {
			gceService.setCredentials(credentialsJson);
			console.log('GCE credentials set from stored key (in-memory)');
		}
	}
}

// Helper function to check and prompt for project ID
async function checkAndPromptForProjectId() {
	const config = vscode.workspace.getConfiguration('gcevm');
	const projectId = config.get<string>('projectId');

	if (!projectId || projectId.trim() === '') {
		// Show an information message with options
		const result = await vscode.window.showInformationMessage(
			'GCE VM Manager: No project ID configured. Would you like to set it now?',
			'Set Project ID',
			'Open Settings',
			'Later'
		);

		if (result === 'Set Project ID') {
			// Prompt for project ID
			const inputProjectId = await vscode.window.showInputBox({
				prompt: 'Enter your Google Cloud Project ID',
				placeHolder: 'my-gcp-project-123',
				validateInput: (value) => {
					if (!value || value.trim() === '') {
						return 'Project ID cannot be empty';
					}
					// Basic validation for GCP project ID format
					if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value)) {
						return 'Invalid project ID format. Must be 6-30 characters, start with lowercase letter, and contain only lowercase letters, numbers, and hyphens.';
					}
					return null;
				}
			});

			if (inputProjectId) {
				// Save to workspace configuration
				await config.update('projectId', inputProjectId, vscode.ConfigurationTarget.Global);
				vscode.window.showInformationMessage(`Project ID set to: ${inputProjectId}`);
			}
		} else if (result === 'Open Settings') {
			// Open settings to the gcevm section
			vscode.commands.executeCommand('workbench.action.openSettings', 'gcevm.projectId');
		}
	}
}

// This method is called when your extension is deactivated
export function deactivate() {}

// HTML for settings panel
function getSettingsHtml(projectId: string, defaultZone: string, hasCredentials: boolean): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>GCE VM Manager Settings</title>
	<style>
		body {
			padding: 20px;
			color: var(--vscode-foreground);
			font-family: var(--vscode-font-family);
		}
		h1 {
			font-size: 24px;
			margin-bottom: 20px;
		}
		h2 {
			font-size: 18px;
			margin-top: 30px;
			margin-bottom: 15px;
			border-bottom: 1px solid var(--vscode-panel-border);
			padding-bottom: 5px;
		}
		.setting-group {
			margin-bottom: 20px;
		}
		label {
			display: block;
			margin-bottom: 5px;
			font-weight: 600;
		}
		input[type="text"] {
			width: 100%;
			padding: 8px;
			background: var(--vscode-input-background);
			color: var(--vscode-input-foreground);
			border: 1px solid var(--vscode-input-border);
			border-radius: 2px;
			font-family: var(--vscode-font-family);
		}
		button {
			padding: 8px 16px;
			background: var(--vscode-button-background);
			color: var(--vscode-button-foreground);
			border: none;
			border-radius: 2px;
			cursor: pointer;
			font-family: var(--vscode-font-family);
			margin-right: 10px;
			margin-top: 10px;
		}
		button:hover {
			background: var(--vscode-button-hoverBackground);
		}
		button.secondary {
			background: var(--vscode-button-secondaryBackground);
			color: var(--vscode-button-secondaryForeground);
		}
		button.secondary:hover {
			background: var(--vscode-button-secondaryHoverBackground);
		}
		.status {
			display: inline-block;
			padding: 4px 8px;
			border-radius: 3px;
			font-size: 12px;
			margin-left: 10px;
		}
		.status.success {
			background: var(--vscode-testing-iconPassed);
			color: white;
		}
		.status.error {
			background: var(--vscode-testing-iconFailed);
			color: white;
		}
		.description {
			color: var(--vscode-descriptionForeground);
			font-size: 12px;
			margin-top: 5px;
		}
	</style>
</head>
<body>
	<h1>GCE VM Manager Settings</h1>

	<h2>Project Configuration</h2>
	<div class="setting-group">
		<label for="projectId">Project ID</label>
		<input type="text" id="projectId" value="${projectId}" placeholder="my-gcp-project-123">
		<div class="description">Your Google Cloud Project ID</div>
		<button onclick="saveProjectId()">Save Project ID</button>
	</div>

	<div class="setting-group">
		<label for="defaultZone">Default Zone</label>
		<input type="text" id="defaultZone" value="${defaultZone}" placeholder="us-west1-b">
		<div class="description">Default zone for VM operations</div>
		<button onclick="saveZone()">Save Zone</button>
	</div>

	<h2>Credentials</h2>
	<div class="setting-group">
		<label>Service Account Credentials ${hasCredentials ? '<span class="status success">Configured</span>' : '<span class="status error">Not Set</span>'}</label>
		<div class="description">Upload a service account JSON key file for authentication</div>
		<button onclick="uploadCredentials()">Upload New Credentials</button>
		${hasCredentials ? '<button class="secondary" onclick="clearCredentials()">Clear Credentials</button>' : ''}
	</div>

	<h2>Disk Management</h2>
	<div class="setting-group">
		<label>Full Disk Scan</label>
		<div class="description">Scan all zones for disks (may take 10-30 seconds)</div>
		<button onclick="fullScan()">Run Full Scan</button>
	</div>

	<script>
		const vscode = acquireVsCodeApi();

		function saveProjectId() {
			const projectId = document.getElementById('projectId').value;
			vscode.postMessage({
				command: 'saveProjectId',
				projectId: projectId
			});
		}

		function saveZone() {
			const zone = document.getElementById('defaultZone').value;
			vscode.postMessage({
				command: 'saveZone',
				zone: zone
			});
		}

		function uploadCredentials() {
			vscode.postMessage({
				command: 'uploadCredentials'
			});
		}

		function clearCredentials() {
			vscode.postMessage({
				command: 'clearCredentials'
			});
		}

		function fullScan() {
			vscode.postMessage({
				command: 'fullScan'
			});
		}

		// Listen for messages from extension
		window.addEventListener('message', event => {
			const message = event.data;
			switch (message.command) {
				case 'credentialsUpdated':
					location.reload();
					break;
				case 'credentialsCleared':
					location.reload();
					break;
			}
		});
	</script>
</body>
</html>`;
}
