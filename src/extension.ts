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

		// Check if system is configured (has credentials AND project ID)
		const config = vscode.workspace.getConfiguration('gcevm');
		const projectId = config.get<string>('projectId');
		const isConfigured = hasCredentials && !!projectId;
		console.log(`Step 3.5: System configured: ${isConfigured} (credentials: ${hasCredentials}, projectId: ${!!projectId})`);
		vscode.commands.executeCommand('setContext', 'gcevm.isConfigured', isConfigured);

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

		// Function to update badge with running VM count
		async function updateBadge() {
			try {
				const count = await unifiedProvider.getRunningCount();
				if (count > 0) {
					treeView.badge = {
						tooltip: `${count} running VM${count > 1 ? 's' : ''}`,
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
			const vmProvider = unifiedProvider.getVMProvider();

			try {
				// Set starting state
				vmProvider.setTransitionalState(vmItem.vmName, 'starting');

				// Check if instance already exists
				if (vmItem.instance) {
					// Instance exists, just start it
					const success = await gceService.startInstance(vmItem.vmName, zone);
					if (success) {
						await unifiedProvider.refresh(true);  // Full refresh to ensure cache is updated
						// Update SSH config
						await updateSSHConfig();
					} else {
						vscode.window.showErrorMessage(`Failed to start VM ${vmItem.vmName}`);
					}
				} else {
					// No instance exists, need to create one with template
					const template = vmItem.assignedTemplate;
					if (!template) {
						vscode.window.showErrorMessage(`Cannot launch ${vmItem.vmName}: No template assigned. Please assign a template first.`);
						vmProvider.clearTransitionalState(vmItem.vmName);
						return;
					}

					const success = await gceService.createInstance(
						vmItem.vmName,
						vmItem.disk.name,
						template.machineType,
						zone,
						template.gpuType,
						template.gpuCount,
						template.maxRunDuration
					);

					if (success) {
						await unifiedProvider.refresh(true);  // Full refresh to ensure cache is updated
						// Update SSH config
						await updateSSHConfig();
					} else {
						vscode.window.showErrorMessage(`Failed to create VM ${vmItem.vmName}`);
					}
				}

				// Clear starting state
				vmProvider.clearTransitionalState(vmItem.vmName);
			} catch (error) {
				vscode.window.showErrorMessage(`Error launching VM ${vmItem.vmName}: ${error}`);
				vmProvider.clearTransitionalState(vmItem.vmName);
			}
		}
	});

	// Register stop VM command
	// Stop = delete the instance completely (leaves only the disk)
	const stopCommand = vscode.commands.registerCommand('gcevm.stopVM', async (vmItem) => {
		if (vmItem && vmItem.vmName) {
			const zone = vmItem.disk?.zone || vmItem.instance?.zone;
			const vmProvider = unifiedProvider.getVMProvider();

			try {
				// Set stopping state
				vmProvider.setTransitionalState(vmItem.vmName, 'stopping');

				const success = await gceService.deleteInstance(vmItem.vmName, zone);
				if (success) {
					await unifiedProvider.refresh(true);  // Full refresh to ensure cache is updated
				} else {
					vscode.window.showErrorMessage(`Failed to stop VM ${vmItem.vmName}`);
				}

				// Clear stopping state
				vmProvider.clearTransitionalState(vmItem.vmName);
			} catch (error) {
				vscode.window.showErrorMessage(`Error stopping VM ${vmItem.vmName}: ${error}`);
				vmProvider.clearTransitionalState(vmItem.vmName);
			}
		}
	});

	const setMaxRunDurationCommand = vscode.commands.registerCommand('gcevm.setMaxRunDuration', async (vmItem) => {
		if (vmItem && vmItem.vmName) {
			const zone = vmItem.disk?.zone || vmItem.instance?.zone;

			// Check if instance is running
			if (!vmItem.instance || vmItem.instance.status !== 'RUNNING') {
				vscode.window.showWarningMessage(`VM ${vmItem.vmName} is not running. Max run duration can only be set on running instances.`);
				return;
			}

			// Show options: Extend or Remove
			const action = await vscode.window.showQuickPick(['Extend Time Limit', 'Remove Time Limit'], {
				placeHolder: 'Choose action for max run duration'
			});

			if (!action) { return; }

			let maxRunDuration: string | null = null;

			if (action === 'Extend Time Limit') {
				// Ask for new duration
				const durationInput = await vscode.window.showInputBox({
					prompt: 'Enter max run duration (e.g., "2h", "30m", "1d2h30m")',
					placeHolder: 'e.g., 2h or 1d2h30m',
					validateInput: (value) => {
						if (!value || value.trim() === '') {
							return 'Duration cannot be empty. Use "Remove Time Limit" to clear.';
						}
						// Validate format: must contain number followed by d/h/m/s
						if (!/^\d+[dhms](\d+[dhms])*$/i.test(value.trim())) {
							return 'Invalid format. Use combinations like "2h", "30m", "1d2h30m"';
						}
						return null;
					}
				});

				if (!durationInput) { return; }
				maxRunDuration = durationInput.trim();
			} else {
				// Remove time limit (clear)
				maxRunDuration = null;
			}

			try {
				vscode.window.showInformationMessage(`Updating max run duration for ${vmItem.vmName}...`);
				const success = await gceService.setMaxRunDuration(vmItem.vmName, maxRunDuration, zone);
				if (success) {
					const message = maxRunDuration
						? `Max run duration set to ${maxRunDuration} for ${vmItem.vmName}`
						: `Max run duration removed for ${vmItem.vmName}`;
					vscode.window.showInformationMessage(message);
				}
			} catch (error) {
				vscode.window.showErrorMessage(`Error updating max run duration for ${vmItem.vmName}: ${error}`);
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

		// Ask for max run duration (optional)
		const maxRunDuration = await vscode.window.showInputBox({
			prompt: 'Max run duration (optional, e.g., "2h", "30m", "1d2h30m"). Leave empty for no limit.',
			placeHolder: 'Leave empty for no time limit',
			validateInput: (value) => {
				if (!value || value.trim() === '') {
					return null; // Empty is valid
				}
				// Validate format: must contain number followed by d/h/m/s
				if (!/^\d+[dhms](\d+[dhms])*$/i.test(value.trim())) {
					return 'Invalid format. Use combinations like "2h", "30m", "1d2h30m"';
				}
				return null;
			}
		});

		// Add the template
		const newTemplate = {
			machineType,
			gpuType,
			gpuCount,
			maxRunDuration: maxRunDuration && maxRunDuration.trim() !== '' ? maxRunDuration.trim() : undefined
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

		// Ask for max run duration (optional)
		const maxRunDuration = await vscode.window.showInputBox({
			prompt: 'Max run duration (optional, e.g., "2h", "30m", "1d2h30m"). Leave empty for no limit.',
			placeHolder: 'Leave empty for no time limit',
			value: oldTemplate.maxRunDuration || '',
			validateInput: (value) => {
				if (!value || value.trim() === '') {
					return null; // Empty is valid
				}
				// Validate format: must contain number followed by d/h/m/s
				if (!/^\d+[dhms](\d+[dhms])*$/i.test(value.trim())) {
					return 'Invalid format. Use combinations like "2h", "30m", "1d2h30m"';
				}
				return null;
			}
		});

		// Update the template
		const updatedTemplate = {
			machineType,
			gpuType,
			gpuCount,
			maxRunDuration: maxRunDuration && maxRunDuration.trim() !== '' ? maxRunDuration.trim() : undefined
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

	// Register command to ensure VM is running (called before SSH connection)
	const ensureVMRunningCommand = vscode.commands.registerCommand('gcevm.ensureVMRunning', async (vmNameWithZone: string) => {
		try {
			// Parse the VM name format: <vm-name>.<zone>.<project-id>
			const parts = vmNameWithZone.split('.');
			if (parts.length < 3) {
				console.error(`Invalid VM name format: ${vmNameWithZone}`);
				return;
			}

			const vmName = parts[0];
			const zone = parts[1];
			const projectId = parts.slice(2).join('.'); // Handle project IDs with dots

			console.log(`Ensuring VM ${vmName} in zone ${zone} is running...`);

			// Check if GCE service is initialized
			if (!gceService.isInitialized()) {
				await gceService.initialize();
			}

			// Check if instance exists and its status
			const instance = await gceService.getInstance(vmName, zone);

			if (!instance) {
				vscode.window.showErrorMessage(
					`VM "${vmName}" does not have a running instance. Please start it from the GCE VM Manager first.`
				);
				return;
			}

			if (instance.status === 'RUNNING') {
				console.log(`VM ${vmName} is already running`);
				return;
			}

			// VM exists but is not running - start it
			vscode.window.showInformationMessage(`Starting VM ${vmName}...`);
			const success = await gceService.startInstance(vmName, zone);

			if (!success) {
				vscode.window.showErrorMessage(`Failed to start VM ${vmName}`);
				return;
			}

			// Wait for VM to be ready
			await vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: `Waiting for VM ${vmName} to be ready...`,
				cancellable: false
			}, async (progress) => {
				progress.report({ message: 'VM is starting...' });
				await waitForVMReady(vmName, zone);
				progress.report({ message: 'VM is ready!' });
			});

			vscode.window.showInformationMessage(`VM ${vmName} is now running and ready for SSH`);

		} catch (error) {
			console.error(`Error ensuring VM is running: ${error}`);
			vscode.window.showErrorMessage(`Error starting VM: ${error}`);
		}
	});

	// Register connect to VM command (similar to WSL/Remote-SSH)
	const connectToVMCommand = vscode.commands.registerCommand('gcevm.connectToVM', async (vmItem) => {
		if (!vmItem || !vmItem.vmName) { return; }

		const zone = vmItem.disk?.zone || vmItem.instance?.zone;
		const vmName = vmItem.vmName;
		const vmProvider = unifiedProvider.getVMProvider();

		try {
			// Check if VM is running
			if (vmItem.status !== 'running') {
				// Set starting state
				vmProvider.setTransitionalState(vmName, 'starting');

				// Check if instance exists or needs to be created
				if (vmItem.instance) {
					// Instance exists, just start it
					const success = await gceService.startInstance(vmName, zone);
					if (!success) {
						vscode.window.showErrorMessage(`Failed to start VM ${vmName}`);
						vmProvider.clearTransitionalState(vmName);
						return;
					}
				} else {
					// No instance exists, need to create one with template
					const template = vmItem.assignedTemplate;
					if (!template) {
						vscode.window.showErrorMessage(`Cannot launch ${vmName}: No template assigned. Please assign a template first.`);
						vmProvider.clearTransitionalState(vmName);
						return;
					}

					const success = await gceService.createInstance(
						vmName,
						vmItem.disk.name,
						template.machineType,
						zone,
						template.gpuType,
						template.gpuCount,
						template.maxRunDuration
					);

					if (!success) {
						vscode.window.showErrorMessage(`Failed to create VM ${vmName}`);
						vmProvider.clearTransitionalState(vmName);
						return;
					}
				}

				// Wait for VM to be fully running and SSH-ready
				await vscode.window.withProgress({
					location: vscode.ProgressLocation.Notification,
					title: `Waiting for VM ${vmName} to be ready...`,
					cancellable: false
				}, async (progress) => {
					progress.report({ message: 'VM is starting...' });
					await waitForVMReady(vmName, zone);
					progress.report({ message: 'VM is ready!' });
				});

				// Clear starting state and refresh the view
				vmProvider.clearTransitionalState(vmName);
				await unifiedProvider.refresh();
			}

			// Update SSH config
			await updateSSHConfig();

			// Connect via Remote-SSH
			const config = vscode.workspace.getConfiguration('gcevm');
			const projectId = config.get<string>('projectId');

			if (!projectId) {
				vscode.window.showErrorMessage('Project ID not configured. Please set gcevm.projectId in settings.');
				return;
			}

			// The SSH hostname format from gcloud compute config-ssh is: <instance>.<zone>.<project>
			const sshHost = `${vmName}.${zone}.${projectId}`;

			console.log('=== SSH Connection Details ===');
			console.log('VM Name:', vmName);
			console.log('Zone:', zone);
			console.log('Project ID:', projectId);
			console.log('SSH Host:', sshHost);
			console.log('==============================');

			// Open Remote-SSH connection using URI
			// Use tilde (~) to connect to user's home directory
			const sshUri = vscode.Uri.parse(`vscode-remote://ssh-remote+${sshHost}/~`);
			console.log('Opening SSH URI:', sshUri.toString());
			await vscode.commands.executeCommand('vscode.openFolder', sshUri, { forceNewWindow: true });

		} catch (error) {
			vscode.window.showErrorMessage(`Error connecting to VM ${vmName}: ${error}`);
			vmProvider.clearTransitionalState(vmName);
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
			// Update isConfigured context
			const config = vscode.workspace.getConfiguration('gcevm');
			const projectId = config.get<string>('projectId');
			const isConfiguredNow = !!projectId;
			vscode.commands.executeCommand('setContext', 'gcevm.isConfigured', isConfiguredNow);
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
		// Update isConfigured context (no credentials = not configured)
		vscode.commands.executeCommand('setContext', 'gcevm.isConfigured', false);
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
					case 'saveSettings':
						await config.update('projectId', message.projectId, vscode.ConfigurationTarget.Global);
						await config.update('defaultZone', message.zone, vscode.ConfigurationTarget.Global);
						vscode.window.showInformationMessage(`Settings saved: Project ID: ${message.projectId}, Zone: ${message.zone}`);
						// Reinitialize GCE service
						await gceService.reinitialize();
						// Update isConfigured context
						const hasCredsNow = await simpleAuthService.hasCredentials();
						const isConfiguredNow = hasCredsNow && !!message.projectId;
						vscode.commands.executeCommand('setContext', 'gcevm.isConfigured', isConfiguredNow);
						break;
					case 'setupAutoStart':
						// Trigger the setupAutoStart command
						vscode.commands.executeCommand('gcevm.setupAutoStart');
						break;
					case 'openGcloudAuthTerminal':
						// Open a terminal for user to authenticate with gcloud
						const terminal = vscode.window.createTerminal('gcloud auth');
						terminal.show();
						terminal.sendText('echo "Run the following command to authenticate with gcloud:"');
						terminal.sendText('echo "  gcloud auth login"');
						terminal.sendText('echo ""');
						terminal.sendText('echo "After authenticating, you can close this terminal and use Auto-Generate Credentials."');
						break;
					case 'autoGenerateCredentials':
						const currentProjectId = config.get<string>('projectId');
						if (!currentProjectId || currentProjectId.trim() === '') {
							vscode.window.showErrorMessage('Please set Project ID first before auto-generating credentials.');
							break;
						}
						const autoGenSuccess = await simpleAuthService.autoGenerateCredentials(currentProjectId);
						if (autoGenSuccess) {
							await setupGCECredentials(simpleAuthService);
							await gceService.reinitialize();
							vmProvider.setHasCredentials(true);
							vscode.window.showInformationMessage('Credentials updated successfully!');
							// Update webview
							panel.webview.postMessage({ command: 'credentialsUpdated' });
						}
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

	// Register auto-start setup command
	const setupAutoStartCommand = vscode.commands.registerCommand('gcevm.setupAutoStart', async () => {
		const config = vscode.workspace.getConfiguration('gcevm');
		const projectId = config.get<string>('projectId');

		if (!projectId) {
			vscode.window.showErrorMessage('Project ID not configured. Please set gcevm.projectId in settings first.');
			return;
		}

		const platform = process.platform;
		const scriptName = platform === 'win32' ? 'gcevm-ssh-wrapper.bat' : 'gcevm-ssh-wrapper.sh';
		const extensionPath = context.extensionPath;
		const scriptPath = `${extensionPath}/scripts/${scriptName}`;

		const fs = require('fs');
		const path = require('path');

		// Check if script exists
		if (!fs.existsSync(scriptPath)) {
			vscode.window.showErrorMessage(`Wrapper script not found at: ${scriptPath}`);
			return;
		}

		// Show initial setup dialog
		const setupChoice = await vscode.window.showInformationMessage(
			`Auto-Start SSH Wrapper Setup\n\nThis will add an auto-start pattern to ~/.ssh/config for all VMs in project: ${projectId}\n\nThe wrapper script runs from the extension directory - no copying needed!`,
			{ modal: true },
			'Setup Now',
			'Manual Setup',
			'Cancel'
		);

		if (setupChoice === 'Cancel') {
			return;
		}

		if (setupChoice === 'Manual Setup') {
			// Show manual instructions
			const scriptPathForDisplay = platform === 'win32' ? scriptPath.replace(/\\/g, '/') : scriptPath;
			const message = `Manual Auto-Start SSH Wrapper Setup:

Add this to the top of ~/.ssh/config (before the Google Compute Engine section):

# GCE VM Manager auto-start for project: ${projectId}
Host *.*.${projectId}
    Match exec "${scriptPathForDisplay} %h"

The wrapper script is located at:
${scriptPath}

No need to copy the script - it runs directly from the extension directory!`;

			vscode.window.showInformationMessage(message, { modal: true });
			return;
		}

		// Automatic setup
		try {
			// Add auto-start pattern to SSH config
			await addAutoStartToSSHConfig(projectId, scriptPath);

			vscode.window.showInformationMessage(
				`✓ Auto-start setup complete!\n\nPattern added to ~/.ssh/config\n\nVMs will automatically start when you connect via SSH.`
			);

		} catch (error) {
			vscode.window.showErrorMessage(`Setup failed: ${error}`);
			console.error('Auto-start setup error:', error);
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

		console.log('Step 6: Registering extension subscriptions...');
		context.subscriptions.push(
			treeView,
			showVMViewCommand,
			showTemplateViewCommand,
			refreshCommand,
			launchCommand,
			stopCommand,
			setMaxRunDurationCommand,
			addTemplateCommand,
			editTemplateCommand,
			deleteTemplateCommand,
			assignTemplateCommand,
			ensureVMRunningCommand,
			connectToVMCommand,
			setupCredentialsCommand,
			clearCredentialsCommand,
			openSettingsCommand,
			fullScanCommand,
			setupAutoStartCommand,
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

// Helper function to wait for VM to be ready for SSH connections
async function waitForVMReady(vmName: string, zone: string | undefined): Promise<void> {
	const maxAttempts = 60; // 5 minutes max (5 second intervals)
	let attempts = 0;

	while (attempts < maxAttempts) {
		try {
			// Check if instance is RUNNING
			const instance = await gceService.getInstance(vmName, zone);

			if (instance && instance.status === 'RUNNING') {
				// VM is running, wait a bit more for SSH to be ready
				console.log(`VM ${vmName} is RUNNING, waiting for SSH...`);
				// Wait an additional 30 seconds for SSH daemon to start
				await new Promise(resolve => setTimeout(resolve, 30000));
				return;
			}

			console.log(`VM ${vmName} status: ${instance?.status || 'unknown'}, waiting...`);
		} catch (error) {
			console.error(`Error checking VM status: ${error}`);
		}

		// Wait 5 seconds before checking again
		await new Promise(resolve => setTimeout(resolve, 5000));
		attempts++;
	}

	throw new Error(`Timeout waiting for VM ${vmName} to be ready`);
}

// Helper function to update SSH config using gcloud with auto-start capability
async function updateSSHConfig(): Promise<void> {
	try {
		const config = vscode.workspace.getConfiguration('gcevm');
		const projectId = config.get<string>('projectId');

		if (!projectId) {
			console.warn('Cannot update SSH config: No project ID configured');
			return;
		}

		console.log('Updating SSH config via gcloud compute config-ssh...');

		// Run gcloud compute config-ssh
		const { exec } = require('child_process');
		const { promisify } = require('util');
		const execPromise = promisify(exec);

		const command = `gcloud compute config-ssh --project=${projectId}`;
		console.log(`Running: ${command}`);

		const { stdout, stderr } = await execPromise(command);

		if (stdout) {
			console.log('gcloud compute config-ssh output:', stdout);
		}
		if (stderr) {
			console.log('gcloud compute config-ssh stderr:', stderr);
		}

		console.log('SSH config updated successfully');

	} catch (error: any) {
		// Don't show error to user - SSH config update is optional
		console.error('Failed to update SSH config:', error);

		// Check if gcloud is not installed
		if (error.message && error.message.includes('gcloud')) {
			console.warn('gcloud CLI may not be installed or not in PATH');
		}
	}
}

// Helper function to add auto-start wildcard pattern to SSH config
async function addAutoStartToSSHConfig(projectId: string, scriptPath: string): Promise<void> {
	try {
		const os = require('os');
		const fs = require('fs');
		const path = require('path');

		const sshConfigPath = path.join(os.homedir(), '.ssh', 'config');

		// Check if SSH config exists
		if (!fs.existsSync(sshConfigPath)) {
			console.log('SSH config file does not exist, skipping auto-start setup');
			return;
		}

		// Read current SSH config
		let sshConfig = fs.readFileSync(sshConfigPath, 'utf8');

		// Check if we already have the auto-start pattern for this project
		const markerComment = `# GCE VM Manager auto-start for project: ${projectId}`;
		if (sshConfig.includes(markerComment)) {
			console.log('Auto-start pattern already exists in SSH config');
			vscode.window.showInformationMessage(
				`Auto-start is already configured for project: ${projectId}`
			);
			return;
		}

		// Use full path to script (no need to add to PATH)
		// On Windows with Git Bash or WSL, use Unix-style path
		const platform = process.platform;
		let scriptPathForSSH = scriptPath;
		if (platform === 'win32') {
			// Convert Windows path to Unix-style for sh -c
			scriptPathForSSH = scriptPath.replace(/\\/g, '/');
		}

		// Create the wildcard Host pattern
		// The wrapper script will start the VM if needed, then SSH will use the specific Host entry below
		const autoStartPattern = `
${markerComment}
# This pattern applies auto-start to all VMs in this project
# The wrapper starts the VM, then SSH continues with the matching Host entry below
Host *.*.${projectId}
    Match exec "${scriptPathForSSH} %h"

`;

		// Find the position to insert (before first "# Google Compute Engine" comment or at the beginning)
		const gcloudMarker = '# Google Compute Engine';
		const insertPos = sshConfig.indexOf(gcloudMarker);

		if (insertPos !== -1) {
			// Insert before gcloud-managed section
			sshConfig = sshConfig.slice(0, insertPos) + autoStartPattern + sshConfig.slice(insertPos);
		} else {
			// Prepend to the file
			sshConfig = autoStartPattern + sshConfig;
		}

		// Write back to SSH config
		fs.writeFileSync(sshConfigPath, sshConfig, 'utf8');
		console.log('Auto-start pattern added to SSH config successfully');

	} catch (error) {
		console.error('Failed to add auto-start pattern to SSH config:', error);
		throw error; // Re-throw so caller can handle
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
	</div>

	<div class="setting-group">
		<label for="defaultZone">Default Zone</label>
		<input type="text" id="defaultZone" value="${defaultZone}" placeholder="us-west1-b">
		<div class="description">Default zone for VM operations</div>
	</div>

	<div class="setting-group">
		<button onclick="saveSettings()">Save Settings</button>
	</div>

	<h2>Credentials</h2>
	<div class="setting-group">
		<label>Google Cloud CLI Authentication</label>
		<div class="description">Authenticate with gcloud CLI (required for auto-generate) - opens terminal</div>
		<button class="secondary" onclick="openGcloudAuthTerminal()">Authenticate with gcloud</button>
	</div>

	<div class="setting-group">
		<label>Service Account Credentials ${hasCredentials ? '<span class="status success">Configured</span>' : '<span class="status error">Not Set</span>'}</label>
		<div class="description">Authentication for Google Cloud API access</div>
		<button onclick="autoGenerateCredentials()">Auto-Generate Credentials</button>
		<button class="secondary" onclick="uploadCredentials()">Upload Key File</button>
		${hasCredentials ? '<button class="secondary" onclick="clearCredentials()">Clear Credentials</button>' : ''}
	</div>

	<h2>SSH Auto-Start</h2>
	<div class="setting-group">
		<label>SSH Auto-Start Configuration</label>
		<div class="description">Configure VMs to automatically start when you connect via SSH</div>
		<button onclick="setupAutoStart()">Set Up Auto-Start</button>
	</div>

	<h2>Disk Management</h2>
	<div class="setting-group">
		<label>Full Disk Scan</label>
		<div class="description">Scan all zones for disks (may take 10-30 seconds)</div>
		<button onclick="fullScan()">Run Full Scan</button>
	</div>

	<script>
		const vscode = acquireVsCodeApi();

		function saveSettings() {
			const projectId = document.getElementById('projectId').value;
			const zone = document.getElementById('defaultZone').value;
			vscode.postMessage({
				command: 'saveSettings',
				projectId: projectId,
				zone: zone
			});
		}

		function setupAutoStart() {
			vscode.postMessage({
				command: 'setupAutoStart'
			});
		}

		function openGcloudAuthTerminal() {
			vscode.postMessage({
				command: 'openGcloudAuthTerminal'
			});
		}

		function autoGenerateCredentials() {
			vscode.postMessage({
				command: 'autoGenerateCredentials'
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
