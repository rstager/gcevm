import * as vscode from 'vscode';
import * as fs from 'fs';

/**
 * Simple authentication service using service account keys
 * Stores the key securely in VSCode secrets (global scope)
 */
export class SimpleAuthService {
    private static readonly KEY_STORAGE_KEY = 'gcp-service-account-key';

    private context: vscode.ExtensionContext;

    constructor(context: vscode.ExtensionContext) {
        this.context = context;
    }

    /**
     * Check if user has a service account key stored
     */
    async hasCredentials(): Promise<boolean> {
        const key = await this.context.secrets.get(SimpleAuthService.KEY_STORAGE_KEY);
        return key !== undefined && key !== null && key.trim().length > 0;
    }

    /**
     * Get the stored service account key
     */
    async getCredentials(): Promise<string | null> {
        const key = await this.context.secrets.get(SimpleAuthService.KEY_STORAGE_KEY);
        return key || null;
    }

    /**
     * Prompt user to select service account JSON file and store it
     */
    async setupCredentials(): Promise<boolean> {
        try {
            console.log('SimpleAuthService: Starting credentials setup...');

            // Show info message
            const result = await vscode.window.showInformationMessage(
                '🔐 Set up Google Cloud authentication',
                {
                    modal: true,
                    detail: 'Select your service account JSON key file. This will be stored securely and work across all workspaces.'
                },
                'Select File',
                'Cancel'
            );

            if (result !== 'Select File') {
                return false;
            }

            // Let user select the JSON file
            const fileUri = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'JSON files': ['json'],
                    'All files': ['*']
                },
                title: 'Select Service Account JSON Key File'
            });

            if (!fileUri || fileUri.length === 0) {
                vscode.window.showWarningMessage('No file selected');
                return false;
            }

            const filePath = fileUri[0].fsPath;
            console.log(`SimpleAuthService: Reading key from: ${filePath}`);

            // Read the file
            const keyContent = fs.readFileSync(filePath, 'utf8');

            // Validate it's valid JSON
            let keyData;
            try {
                keyData = JSON.parse(keyContent);
            } catch (error) {
                vscode.window.showErrorMessage('Invalid JSON file. Please select a valid service account key file.');
                return false;
            }

            // Validate it looks like a service account key
            if (!keyData.type || keyData.type !== 'service_account') {
                vscode.window.showErrorMessage('This doesn\'t appear to be a service account key file. Please select the correct JSON file.');
                return false;
            }

            if (!keyData.project_id || !keyData.private_key || !keyData.client_email) {
                vscode.window.showErrorMessage('Service account key file is missing required fields.');
                return false;
            }

            console.log(`SimpleAuthService: Key validated for project: ${keyData.project_id}`);

            // Store the key content in secrets (global storage)
            await this.context.secrets.store(SimpleAuthService.KEY_STORAGE_KEY, keyContent);
            console.log('SimpleAuthService: Key stored in secrets');

            // Also update project ID in settings if not already set
            const config = vscode.workspace.getConfiguration('gcevm');
            const existingProjectId = config.get<string>('projectId');

            if (!existingProjectId || existingProjectId.trim() === '') {
                await config.update('projectId', keyData.project_id, vscode.ConfigurationTarget.Global);
                console.log(`SimpleAuthService: Project ID set to: ${keyData.project_id}`);
            }

            vscode.window.showInformationMessage(
                `✅ Successfully configured authentication for project: ${keyData.project_id}`
            );

            return true;

        } catch (error) {
            console.error('SimpleAuthService: Setup failed:', error);
            vscode.window.showErrorMessage(`Failed to set up credentials: ${error}`);
            return false;
        }
    }

    /**
     * Remove stored credentials
     */
    async clearCredentials(): Promise<void> {
        await this.context.secrets.delete(SimpleAuthService.KEY_STORAGE_KEY);
        console.log('SimpleAuthService: Credentials cleared');
        vscode.window.showInformationMessage('✅ Credentials removed');
    }

    /**
     * Get project ID from stored key
     */
    async getProjectId(): Promise<string | null> {
        const keyContent = await this.getCredentials();
        if (!keyContent) {
            return null;
        }

        try {
            const keyData = JSON.parse(keyContent);
            return keyData.project_id || null;
        } catch (error) {
            console.error('SimpleAuthService: Failed to parse stored key:', error);
            return null;
        }
    }

    /**
     * Auto-generate service account credentials using gcloud
     */
    async autoGenerateCredentials(projectId: string): Promise<boolean> {
        try {
            console.log('SimpleAuthService: Auto-generating credentials...');

            // Show confirmation dialog
            const result = await vscode.window.showInformationMessage(
                '🔐 Auto-generate Service Account',
                {
                    modal: true,
                    detail: `This will:\n1. Create a new service account in project: ${projectId}\n2. Grant it necessary roles (Compute Admin)\n3. Create and download a key\n4. Store it securely in VSCode\n\nRequires gcloud CLI and proper permissions.`
                },
                'Generate',
                'Cancel'
            );

            if (result !== 'Generate') {
                return false;
            }

            const { exec } = require('child_process');
            const { promisify } = require('util');
            const execPromise = promisify(exec);
            const os = require('os');
            const path = require('path');

            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Generating service account credentials...',
                cancellable: false
            }, async (progress) => {
                // Step 1: Create service account
                progress.report({ message: 'Creating service account...' });
                const saName = `gcevm-sa-${Date.now()}`;
                const saEmail = `${saName}@${projectId}.iam.gserviceaccount.com`;

                try {
                    await execPromise(`gcloud iam service-accounts create ${saName} --display-name="GCE VM Manager" --project=${projectId}`);
                    console.log(`Created service account: ${saEmail}`);
                } catch (error: any) {
                    // Service account might already exist, continue
                    if (!error.message.includes('already exists')) {
                        throw error;
                    }
                }

                // Step 2: Grant roles
                progress.report({ message: 'Granting permissions...' });
                await execPromise(`gcloud projects add-iam-policy-binding ${projectId} --member="serviceAccount:${saEmail}" --role="roles/compute.admin"`);
                console.log('Granted Compute Admin role');

                // Step 3: Create key
                progress.report({ message: 'Creating key file...' });
                const tmpKeyPath = path.join(os.tmpdir(), `gcevm-key-${Date.now()}.json`);
                await execPromise(`gcloud iam service-accounts keys create "${tmpKeyPath}" --iam-account="${saEmail}" --project=${projectId}`);
                console.log(`Created key at: ${tmpKeyPath}`);

                // Step 4: Read and store the key
                progress.report({ message: 'Storing credentials...' });
                const keyContent = fs.readFileSync(tmpKeyPath, 'utf8');

                // Validate JSON
                const keyData = JSON.parse(keyContent);
                if (!keyData.type || keyData.type !== 'service_account') {
                    throw new Error('Generated file is not a valid service account key');
                }

                // Store in secrets
                await this.context.secrets.store(SimpleAuthService.KEY_STORAGE_KEY, keyContent);
                console.log('Key stored in secrets');

                // Clean up temp file
                try {
                    fs.unlinkSync(tmpKeyPath);
                } catch (cleanupError) {
                    console.warn('Failed to delete temp key file:', cleanupError);
                }

                // Update project ID in settings if needed
                const config = vscode.workspace.getConfiguration('gcevm');
                const existingProjectId = config.get<string>('projectId');
                if (!existingProjectId || existingProjectId.trim() === '') {
                    await config.update('projectId', projectId, vscode.ConfigurationTarget.Global);
                }
            });

            vscode.window.showInformationMessage(
                `✅ Successfully auto-generated credentials for project: ${projectId}`
            );

            return true;

        } catch (error) {
            console.error('SimpleAuthService: Auto-generate failed:', error);
            vscode.window.showErrorMessage(`Failed to auto-generate credentials: ${error}`);
            return false;
        }
    }
}
