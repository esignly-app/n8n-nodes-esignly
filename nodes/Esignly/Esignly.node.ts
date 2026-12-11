import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	NodeOperationError,
	NodeApiError,
	ResourceMapperFields,
	ResourceMapperField,
} from 'n8n-workflow';
declare const require: any;
declare const Buffer: any;
const fs = require('fs');
const path = require('path');

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        const r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

function sanitizeIdentifier(key: string, name: string = 'identifier'): string {
    const cleaned = (key || '').trim();
    if (!cleaned) {
        throw new Error(`${name} is required.`);
    }
    if (!/^[a-zA-Z0-9_\-]+$/.test(cleaned)) {
        throw new Error(`Invalid ${name}: contains unsafe characters.`);
    }
    return cleaned;
}

function validateDocumentUrl(urlStr: string): string {
    const trimmed = (urlStr || '').trim();
    if (!trimmed) {
        throw new Error('Document URL cannot be empty.');
    }
    const urlMatch = trimmed.match(/^(https?:\/\/)?([^/:]+)(:\d+)?(\/.*)?$/i);
    if (!urlMatch) {
        throw new Error('Malformed URL format.');
    }
    if (!/^https?:\/\//i.test(trimmed)) {
        throw new Error('Document URL must use http or https protocol.');
    }
    const hostname = (urlMatch[2] || '').toLowerCase();
    if (
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '169.254.169.254' ||
        hostname.startsWith('10.') ||
        hostname.startsWith('192.168.') ||
        /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)
    ) {
        throw new Error('Access to local or private network addresses is restricted for security.');
    }
    return trimmed;
}

const MAX_DOCUMENT_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

export class Esignly implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'eSignly',
		name: 'esignly',
		icon: 'file:esignly.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + " " + $parameter["resource"]}}',
		description: 'Consume eSignly API',
		defaults: {
			name: 'eSignly',
		},
		credentials: [
			{
				name: 'esignlyModernApi',
				required: true,
			},
		],
		inputs: ['main'],
		outputs: ['main'],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Signing Request', value: 'signingRequest' },
					{ name: 'Template', value: 'template' },
					{ name: 'API Key', value: 'apiKey' },
				],
				default: 'signingRequest',
			},
			
			// --- OPERATIONS ---
			
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['apiKey'] } },
				options: [
					{ name: 'Preflight', value: 'preflight', description: 'API key preflight', action: 'Preflight api key' },
				],
				default: 'preflight',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['signingRequest'] } },
				options: [
					{ name: 'Get API Signing Request', value: 'get', description: 'Get full signing request details', action: 'Get a signing request' },
					{ name: 'Download Document', value: 'download', description: 'Download signed document', action: 'Download a signing request document' },
					{ name: 'List API Signing Requests', value: 'list', description: 'List API signing requests', action: 'List signing requests' },
					{ name: 'Create (Raw)', value: 'create', description: 'Create signing request', action: 'Create a signing request' },
					{ name: 'Create From Template', value: 'createFromTemplate', description: 'Create a signing request from template', action: 'Create a signing request from template' },
					{ name: 'Cancel', value: 'cancel', description: 'Cancel signing request', action: 'Cancel a signing request' },
					{ name: 'Delete', value: 'delete', description: 'Delete signing request', action: 'Delete a signing request' },
					{ name: 'Update Recipient Email', value: 'updateRecipientEmail', description: 'Update recipient email', action: 'Update recipient email' },
				],
				default: 'list',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['template'] } },
				options: [
					{ name: 'Get API Template Details', value: 'get', description: 'Get API template details', action: 'Get a template' },
					{ name: 'List API Templates', value: 'list', description: 'List of template', action: 'List templates' },
				],
				default: 'get',
			},
			// --- PROPERTIES ---
			
			// For API Key preflight POST body
			{
				displayName: 'Body (JSON)',
				name: 'body',
				type: 'json',
				default: '{}',
				displayOptions: {
					show: {
						resource: ['apiKey'],
						operation: ['preflight'],
					},
				},
				description: 'Body of the request as a JSON object',
			},
			{
				displayName: 'Document Source',
				name: 'documentSource',
				type: 'options',
				options: [
					{ name: 'Binary Data (From Previous Node)', value: 'binary' },
					{ name: 'Local File Path', value: 'filePath' },
					{ name: 'File URL', value: 'url' },
				],
				default: 'binary',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
					},
				},
				description: 'How to provide the document to be signed',
			},
			{
				displayName: 'File Path',
				name: 'filePath',
				type: 'string',
				default: '',
				placeholder: '/path/to/document.pdf',
				required: true,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						documentSource: ['filePath'],
					},
				},
				description: 'Absolute path to the document file (e.g. /path/to/contract.pdf)',
			},
			{
				displayName: 'Binary Property',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						documentSource: ['binary'],
					},
				},
				description: 'Name of the binary property from previous node containing the document data',
			},
			{
				displayName: 'File URL',
				name: 'fileUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/document.pdf',
				required: true,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						documentSource: ['url'],
					},
				},
				description: 'Public URL to download the document from',
			},
			{
				displayName: 'Idempotency Key',
				name: 'idempotencyKey',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create', 'createFromTemplate'],
					},
				},
				description: 'Optional Idempotency Key (UUID) to prevent duplicate requests. If left empty, an automatic UUID will be generated.',
			},
			{
				displayName: 'Template',
				name: 'templateKey',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getTemplates',
				},
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['createFromTemplate'],
					},
				},
				default: '',
				required: true,
				description: 'Select a template from your eSignly account',
			},
			{
				displayName: 'Template',
				name: 'templateKey',
				type: 'options',
				typeOptions: {
					loadOptionsMethod: 'getTemplates',
				},
				displayOptions: {
					show: {
						resource: ['template'],
						operation: ['get'],
					},
				},
				default: '',
				required: true,
				description: 'Select a template from your eSignly account',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create', 'createFromTemplate'],
					},
				},
				description: 'Title of the signing request',
			},
			{
				displayName: 'Message',
				name: 'message',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create', 'createFromTemplate'],
					},
				},
				description: 'Optional message for the signers',
			},
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['createFromTemplate'],
					},
				},
				description: 'Optional description of the signing request',
			},
			{
				displayName: 'Chain',
				name: 'chain',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['createFromTemplate'],
					},
				},
				description: 'Whether signing should be chained/sequential',
			},
			{
				displayName: 'Signers by Role',
				name: 'templateRoles',
				type: 'resourceMapper',
				noDataExpression: true,
				required: true,
				default: {
					mappingMode: 'defineBelow',
					value: null,
				},
				typeOptions: {
					loadOptionsDependsOn: ['templateKey'],
					resourceMapper: {
						resourceMapperMethod: 'getTemplateRoles',
						mode: 'add',
						fieldWords: {
							singular: 'signer',
							plural: 'signers',
						},
						addAllFields: true,
						multiKeyMatch: false,
					},
				},
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['createFromTemplate'],
					},
				},
				description: 'Fill in the Name and Email for each role defined in the selected template',
			},
			{
				displayName: 'Recipient Input Mode',
				name: 'recipientInputMode',
				type: 'options',
				options: [
					{ name: 'UI', value: 'ui' },
					{ name: 'JSON', value: 'json' },
				],
				default: 'ui',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
					},
				},
				description: 'Whether to use the UI or raw JSON to enter recipients',
			},
			{
				displayName: 'Recipients',
				name: 'recipientsUi',
				type: 'fixedCollection',
				placeholder: 'Add Recipient',
				typeOptions: { multipleValues: true },
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						recipientInputMode: ['ui'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Recipient Properties',
						name: 'recipientValues',
						values: [
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								required: true,
							},
							{
								displayName: 'Email',
								name: 'email',
								type: 'string',
								default: '',
								required: true,
							},
							{
								displayName: 'Role',
								name: 'role',
								type: 'string',
								default: '',
								description: 'Optional role for the signer (e.g. Signer 1)',
							},
							{
								displayName: 'Kind',
								name: 'kind',
								type: 'string',
								default: '',
								displayOptions: {
									show: {
										'/operation': ['createFromTemplate'],
									},
								},
							},
							{
								displayName: 'Private Message',
								name: 'private_message',
								type: 'string',
								default: '',
								displayOptions: {
									show: {
										'/operation': ['createFromTemplate'],
									},
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Recipients (JSON)',
				name: 'recipients',
				type: 'json',
				default: '[]',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						recipientInputMode: ['json'],
					},
				},
				description: 'Array of recipients for the signing request',
			},
			{
				displayName: 'Field Input Mode',
				name: 'fieldInputMode',
				type: 'options',
				options: [
					{ name: 'UI', value: 'ui' },
					{ name: 'JSON', value: 'json' },
				],
				default: 'ui',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
					},
				},
				description: 'Whether to use the UI or raw JSON to enter fields',
			},
			{
				displayName: 'Fields',
				name: 'fieldsUi',
				type: 'fixedCollection',
				placeholder: 'Add Field',
				typeOptions: { multipleValues: true },
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						fieldInputMode: ['ui'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Field Properties',
						name: 'fieldValues',
						values: [
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								options: [
									{ name: 'Signature', value: 'signature' },
									{ name: 'Initials', value: 'initials' },
									{ name: 'Text Field', value: 'text' },
									{ name: 'Date Signed', value: 'date' },
									{ name: 'Checkbox', value: 'checkbox' },
									{ name: 'Dropdown', value: 'dropdown' },
									{ name: 'Radio Buttons', value: 'radio' },
									{ name: 'Stamp', value: 'stamp' },
								],
								default: 'signature',
								required: true,
							},
							{
								displayName: 'Option 1',
								name: 'option1',
								type: 'string',
								default: 'Option 1',
								required: true,
								displayOptions: {
									show: {
										type: ['dropdown', 'radio'],
									},
								},
								description: 'First option (required)',
							},
							{
								displayName: 'Option 2',
								name: 'option2',
								type: 'string',
								default: 'Option 2',
								required: true,
								displayOptions: {
									show: {
										type: ['dropdown', 'radio'],
									},
								},
								description: 'Second option (required)',
							},
							{
								displayName: 'Additional Options',
								name: 'additionalOptionsUi',
								placeholder: 'Add Option',
								type: 'fixedCollection',
								typeOptions: {
									multipleValues: true,
								},
								displayOptions: {
									show: {
										type: ['dropdown', 'radio'],
									},
								},
								default: {},
								options: [
									{
										name: 'optionValues',
										displayName: 'Option',
										values: [
											{
												displayName: 'Option Text',
												name: 'text',
												type: 'string',
												default: '',
												placeholder: 'e.g. Option 3',
												required: true,
												description: 'Text of additional option',
											},
										],
									},
								],
							},
							{
								displayName: 'Recipient Index',
								name: 'recipient_index',
								type: 'number',
								default: 0,
								required: true,
								description: 'Index of the recipient (0-based) this field is for',
							},
							{
								displayName: 'Label',
								name: 'label',
								type: 'string',
								default: '',
							},
							{
								displayName: 'Required',
								name: 'required',
								type: 'boolean',
								default: true,
							},
							{
								displayName: 'Page Number',
								name: 'page',
								type: 'number',
								default: 1,
								required: true,
							},
							{
								displayName: 'X Position (Left)',
								name: 'left',
								type: 'number',
								default: 100,
								required: true,
							},
							{
								displayName: 'Y Position (Top)',
								name: 'top',
								type: 'number',
								default: 100,
								required: true,
							},
							{
								displayName: 'Width',
								name: 'width',
								type: 'number',
								default: 150,
							},
							{
								displayName: 'Height',
								name: 'height',
								type: 'number',
								default: 50,
							},
						],
					},
				],
			},
			{
				displayName: 'Fields (JSON)',
				name: 'fields',
				type: 'json',
				default: '[]',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						fieldInputMode: ['json'],
					},
				},
				description: 'Array of sign fields',
			},
			{
				displayName: 'Polling Timeout (Seconds)',
				name: 'pollingTimeout',
				type: 'number',
				default: 60,
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						sendBinaryData: [true],
					},
				},
				description: 'Maximum time to wait for document conversion before failing',
			},
			
			// For GET specific resources
			{
				displayName: 'Assignment Key',
				name: 'assignmentKey',
				type: 'string',
				displayOptions: { show: { resource: ['signingRequest'], operation: ['get', 'download', 'cancel', 'delete', 'updateRecipientEmail'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Old Email',
				name: 'oldEmail',
				type: 'string',
				displayOptions: { show: { resource: ['signingRequest'], operation: ['updateRecipientEmail'] } },
				default: '',
				required: true,
				description: 'Original email of the recipient',
			},
			{
				displayName: 'New Email',
				name: 'newEmail',
				type: 'string',
				displayOptions: { show: { resource: ['signingRequest'], operation: ['updateRecipientEmail'] } },
				default: '',
				required: true,
				description: 'New email of the recipient',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				const credentials = await this.getCredentials('esignlyModernApi');
				let baseUrl = (credentials?.baseUrl as string || 'https://acc.esignly.com');
				if (baseUrl.endsWith('/')) {
					baseUrl = baseUrl.slice(0, -1);
				}
				
				let options: any = { 
					json: true,
					headers: {
						'Accept': 'application/json',
						'Content-Type': 'application/json'
					}
				};
				
				const parseJson = (paramName: string) => {
					try {
						const val = this.getNodeParameter(paramName, i, '{}') as string;
						if (val && val.trim() !== '') return JSON.parse(val);
					} catch(e) {}
					return {};
				};

				const getBodyWithApiKey = () => {
					const body = parseJson('body');
					// Inject the API key into the body payload as shown in the curl
					body.api_key = credentials?.apiKey;
					return body;
				};

				if (resource === 'apiKey') {
					options.method = 'POST';
					options.url = baseUrl + '/api/v1/api/preflight';
					options.body = getBodyWithApiKey();
				} else if (resource === 'signingRequest') {
					if (operation === 'get') {
						options.method = 'GET';
						const assignmentKey = sanitizeIdentifier(this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key');
						options.url = `${baseUrl}/api/v1/api/signing-requests/${assignmentKey}`;
					} else if (operation === 'download') {
						options.method = 'GET';
						const assignmentKey = sanitizeIdentifier(this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key');
						options.url = `${baseUrl}/api/v1/api/signing-requests/${assignmentKey}/document`;
						options.encoding = null; // Important to receive binary buffer
						options.resolveWithFullResponse = true; // To read content-disposition
					} else if (operation === 'list') {
						options.method = 'GET';
						options.url = `${baseUrl}/api/v1/api/signing-requests`;
					} else if (operation === 'create' || operation === 'createFromTemplate') {
						let recipientsParsed: any[] = [];
						const recipientInputMode = this.getNodeParameter('recipientInputMode', i, 'ui') as string;
						if (recipientInputMode === 'ui') {
							const recipientsUi = this.getNodeParameter('recipientsUi', i, {}) as any;
							if (recipientsUi?.recipientValues) {
								recipientsParsed = recipientsUi.recipientValues.map((r: any) => {
									if (!r.email) {
										throw new NodeOperationError(this.getNode(), 'Recipient email is required.', { itemIndex: i });
									}
									if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,}$/.test(r.email)) {
										throw new NodeOperationError(this.getNode(), 'Invalid recipient email address.', { itemIndex: i });
									}
									const rec: any = { name: r.name, email: r.email };
									if (r.role) rec.role = r.role;
									if (r.kind) rec.kind = r.kind;
									if (r.private_message) rec.private_message = r.private_message;
									return rec;
								});
							}
						} else {
							let rawRecipients = this.getNodeParameter('recipients', i, '[]') as string | object;
							if (typeof rawRecipients === 'string') {
								try { recipientsParsed = JSON.parse(rawRecipients); } catch(e) { recipientsParsed = []; }
							} else {
								recipientsParsed = rawRecipients as any[];
							}
						}

						let fieldsParsed: any[] = [];
						const fieldInputMode = this.getNodeParameter('fieldInputMode', i, 'ui') as string;
						if (fieldInputMode === 'ui') {
							const fieldsUi = this.getNodeParameter('fieldsUi', i, {}) as any;
							if (fieldsUi?.fieldValues) {
								fieldsParsed = fieldsUi.fieldValues.map((fld: any) => {
									const fieldItem: any = {
										type: fld.type === 'initial' ? 'initials' : (fld.type || 'signature'),
										page: parseInt(fld.page, 10) || 1,
										recipient_index: parseInt(fld.recipient_index, 10) || 0,
										top: parseInt(fld.top, 10) || 100,
										left: parseInt(fld.left, 10) || 100,
										width: parseInt(fld.width, 10) || 150,
										height: parseInt(fld.height, 10) || 50,
										required: fld.required !== undefined ? fld.required : true,
									};
									if (fld.label) {
										fieldItem.label = fld.label;
									} else if (fld.type === 'stamp') {
										fieldItem.label = 'Stamp';
									} else if (fld.type === 'date') {
										fieldItem.label = 'Date Signed';
									}

									if (fld.type === 'dropdown' || fld.type === 'radio') {
										let optTexts: string[] = [];

										// 1. Mandatory Option 1 and Option 2
										const o1 = (fld.option1 !== undefined && fld.option1 !== null ? String(fld.option1) : '').trim();
										const o2 = (fld.option2 !== undefined && fld.option2 !== null ? String(fld.option2) : '').trim();

										if (o1) optTexts.push(o1);
										if (o2) optTexts.push(o2);

										// 2. Additional options from fixedCollection
										if (fld.additionalOptionsUi?.optionValues && Array.isArray(fld.additionalOptionsUi.optionValues)) {
											for (const optItem of fld.additionalOptionsUi.optionValues) {
												const val = (optItem && typeof optItem === 'object' ? (optItem.text || '') : String(optItem)).trim();
												if (val) optTexts.push(val);
											}
										}

										// 3. Fallback support for legacy formats (optionsUi or comma-separated options string)
										if (optTexts.length === 0) {
											if (fld.optionsUi?.optionValues && Array.isArray(fld.optionsUi.optionValues)) {
												optTexts = fld.optionsUi.optionValues
													.map((o: any) => (o && typeof o === 'object' ? (o.text || '') : String(o)))
													.map((s: string) => s.trim())
													.filter((s: string) => s.length > 0);
											} else if (typeof fld.options === 'string') {
												optTexts = fld.options.split(',').map((s: string) => s.trim()).filter((s: string) => s.length > 0);
											} else if (Array.isArray(fld.options)) {
												optTexts = fld.options
													.map((o: any) => (typeof o === 'string' ? o : o.text || o.value || ''))
													.map((s: string) => s.trim())
													.filter((s: string) => s.length > 0);
											}
										}

										if (optTexts.length < 2) {
											throw new NodeOperationError(
												this.getNode(),
												`Field "${fieldItem.label || fld.type}" (${fld.type === 'dropdown' ? 'Dropdown' : 'Radio Buttons'}) must have at least 2 options (Option 1 and Option 2 cannot be removed).`,
												{ itemIndex: i }
											);
										}

										fieldItem.value = JSON.stringify({
											type: 'field_config',
											choice: {
												type: 'choice_config',
												mode: 'single',
												options: optTexts,
											},
										});
									}
									return fieldItem;
								});
							}
						} else {
							let rawFields = this.getNodeParameter('fields', i, '[]') as string | object;
							if (typeof rawFields === 'string') {
								try { fieldsParsed = JSON.parse(rawFields); } catch(e) { fieldsParsed = []; }
							} else {
								fieldsParsed = rawFields as any[];
							}
						}

						if (operation === 'create') {
							let documentSource = 'filePath';
							try {
								documentSource = this.getNodeParameter('documentSource', i, 'filePath') as string;
							} catch (e) {
								try {
									const legacySend = this.getNodeParameter('sendBinaryData', i, false) as boolean;
									documentSource = legacySend ? 'binary' : 'filePath';
								} catch (e2) {
									documentSource = 'filePath';
								}
							}

							let binaryDataBuffer: any;
							let fileName = 'document.pdf';
							let mimeType = 'application/pdf';

							if (documentSource === 'filePath') {
								const rawFilePath = this.getNodeParameter('filePath', i, '') as string;
								if (!rawFilePath || !rawFilePath.trim()) {
									throw new NodeOperationError(
										this.getNode(),
										'Please provide a valid "File Path" for the document to be signed.',
										{ itemIndex: i }
									);
								}
								const resolvedPath = path.resolve(rawFilePath.trim());
								if (!fs.existsSync(resolvedPath)) {
									throw new NodeOperationError(
										this.getNode(),
										`File not found at path "${rawFilePath}". Please check the file path.`,
										{ itemIndex: i }
									);
								}
								const stat = fs.statSync(resolvedPath);
								if (!stat.isFile()) {
									throw new NodeOperationError(
										this.getNode(),
										`Specified path "${rawFilePath}" is not a valid file.`,
										{ itemIndex: i }
									);
								}
								if (stat.size > MAX_DOCUMENT_FILE_SIZE) {
									throw new NodeOperationError(
										this.getNode(),
										`File size (${(stat.size / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of 25 MB.`,
										{ itemIndex: i }
									);
								}
								binaryDataBuffer = fs.readFileSync(resolvedPath);
								fileName = path.basename(resolvedPath) || 'document.pdf';
							} else if (documentSource === 'url') {
								const rawFileUrl = this.getNodeParameter('fileUrl', i, '') as string;
								let fileUrl = '';
								try {
									fileUrl = validateDocumentUrl(rawFileUrl);
								} catch (err: any) {
									throw new NodeOperationError(this.getNode(), err.message, { itemIndex: i });
								}
								const resp = await this.helpers.httpRequest({
									method: 'GET',
									url: fileUrl,
									encoding: 'arraybuffer',
								});
								binaryDataBuffer = Buffer.from(resp);
								if (binaryDataBuffer.length > MAX_DOCUMENT_FILE_SIZE) {
									throw new NodeOperationError(
										this.getNode(),
										`Downloaded document (${(binaryDataBuffer.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of 25 MB.`,
										{ itemIndex: i }
									);
								}
								try {
									const urlClean = fileUrl.split('?')[0].split('#')[0];
									fileName = path.basename(urlClean) || 'document.pdf';
								} catch (e) {
									fileName = 'document.pdf';
								}
							} else {
								const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
								try {
									const itemBinaryData = this.helpers.assertBinaryData(i, binaryPropertyName);
									binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
									if (binaryDataBuffer.length > MAX_DOCUMENT_FILE_SIZE) {
										throw new NodeOperationError(
											this.getNode(),
											`Document size (${(binaryDataBuffer.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of 25 MB.`,
											{ itemIndex: i }
										);
									}
									fileName = itemBinaryData.fileName || 'document.pdf';
									mimeType = itemBinaryData.mimeType || 'application/pdf';
								} catch (err: any) {
									if (err instanceof NodeOperationError) throw err;
									throw new NodeOperationError(
										this.getNode(),
										`No binary file data found in property "${binaryPropertyName}". ` +
										`To provide a file directly, change "Document Source" to "Local File Path", ` +
										`or add a "Read/Write Files from Disk" node before this node.`,
										{ itemIndex: i }
									);
								}
							}

							let idempotencyKey = this.getNodeParameter('idempotencyKey', i, '') as string;
							if (!idempotencyKey) {
								idempotencyKey = generateUUID();
							}
							const pollingTimeout = this.getNodeParameter('pollingTimeout', i, 60) as number;
							const title = this.getNodeParameter('title', i, '') as string;
							const message = this.getNodeParameter('message', i, '') as string;
							let recipients = recipientsParsed;
							let fields = fieldsParsed;

							const formData: any = {
								document: {
									value: binaryDataBuffer,
									options: {
										filename: fileName,
										contentType: mimeType,
									},
								},
								title,
							};

							if (message) formData.message = message;

							if (typeof recipients === 'object') {
								formData.recipients = JSON.stringify(recipients);
							} else {
								formData.recipients = recipients;
							}

							if (typeof fields === 'object') {
								formData.fields = JSON.stringify(fields);
							} else {
								formData.fields = fields;
							}

							let uploadOptions: any = {
								method: 'POST',
								url: `${baseUrl}/api/v1/api/signing-requests`,
								headers: {
									'Idempotency-Key': idempotencyKey,
								},
								formData,
								json: true,
							};

							const uploadResponse = await this.helpers.requestWithAuthentication.call(
								this,
								'esignlyModernApi',
								uploadOptions,
							);

							let statusUrl = uploadResponse.status_url;
							if (!statusUrl && uploadResponse.document_conversion) {
								statusUrl = uploadResponse.document_conversion.status_url;
							}

							let documentKey = uploadResponse.document_key;
							if (!documentKey && uploadResponse.document_conversion) {
								documentKey = uploadResponse.document_conversion.document_key;
							}

							if (!statusUrl || !documentKey) {
								throw new Error(`Step 1 failed: Missing keys in response. Response: ${JSON.stringify(uploadResponse)}`);
							}

							if (statusUrl && statusUrl.startsWith('/')) {
								statusUrl = `${baseUrl}${statusUrl}`;
							}

							let isSuccess = false;
							const startTime = Date.now();
							while (!isSuccess) {
								if (Date.now() - startTime > pollingTimeout * 1000) {
									throw new Error(`Polling timeout reached after ${pollingTimeout} seconds.`);
								}
								// @ts-ignore
								await new Promise(resolve => setTimeout(resolve, 5000));

								const pollOptions: any = {
									method: 'GET',
									url: statusUrl,
									json: true,
								};
								const pollResponse = await this.helpers.requestWithAuthentication.call(
									this,
									'esignlyModernApi',
									pollOptions,
								);

								const status = pollResponse?.document_conversion?.status;
								if (status === 'success') {
									isSuccess = true;
								} else if (status === 'failed') {
									throw new Error('Document conversion failed on server.');
								}
							}

							delete formData.document;
							formData.document_key = documentKey;

							const finalizeOptions: any = {
								method: 'POST',
								url: `${baseUrl}/api/v1/api/signing-requests`,
								headers: {
									'Idempotency-Key': idempotencyKey,
								},
								formData,
								json: true,
							};

							const finalizeResponse = await this.helpers.requestWithAuthentication.call(
								this,
								'esignlyModernApi',
								finalizeOptions,
							);

							const executionData = this.helpers.constructExecutionMetaData(
								this.helpers.returnJsonArray([finalizeResponse]),
								{ itemData: { item: i } },
							);
							returnData.push(...executionData);
							continue;
						} else if (operation === 'createFromTemplate') {
							const templateKey = this.getNodeParameter('templateKey', i) as string;
							const title = this.getNodeParameter('title', i, '') as string;
							const message = this.getNodeParameter('message', i, '') as string;
							const description = this.getNodeParameter('description', i, '') as string;
							const chain = this.getNodeParameter('chain', i, false) as boolean;
							let idempotencyKey = this.getNodeParameter('idempotencyKey', i, '') as string;
							if (!idempotencyKey) idempotencyKey = generateUUID();

							let recipients: any[] = [];
							try {
								const templateRolesParam = this.getNodeParameter('templateRoles', i, {}) as any;
								const roleValues = (templateRolesParam && typeof templateRolesParam === 'object' && 'value' in templateRolesParam)
									? templateRolesParam.value
									: templateRolesParam;

								if (roleValues && typeof roleValues === 'object') {
									const roleMap: { [role: string]: { name?: string; email?: string } } = {};
									for (const [key, val] of Object.entries(roleValues)) {
										if (val !== undefined && val !== null && String(val).trim() !== '') {
											const parts = key.split('___');
											if (parts.length === 3 && parts[0] === 'role') {
												const roleName = decodeURIComponent(parts[1]);
												const field = parts[2];
												if (!roleMap[roleName]) {
													roleMap[roleName] = {};
												}
												if (field === 'name') roleMap[roleName].name = String(val).trim();
												if (field === 'email') roleMap[roleName].email = String(val).trim();
											}
										}
									}

									for (const [roleName, data] of Object.entries(roleMap)) {
										if (data.email) {
											if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,}$/.test(data.email)) {
												throw new NodeOperationError(this.getNode(), `Invalid email address "${data.email}" for role "${roleName}".`, { itemIndex: i });
											}
											recipients.push({
												role: roleName,
												name: data.name || data.email,
												email: data.email,
											});
										}
									}
								}
							} catch (e: any) {
								if (e instanceof NodeOperationError) throw e;
							}

							// Fallback to recipientsParsed if templateRoles was not provided
							if (recipients.length === 0 && recipientsParsed.length > 0) {
								recipients = recipientsParsed;
							}

							if (recipients.length === 0) {
								throw new NodeOperationError(
									this.getNode(),
									'Please provide recipient details (Name and Email) for the roles defined in the template.',
									{ itemIndex: i }
								);
							}

							options.method = 'POST';
							options.url = `${baseUrl}/api/v1/api/signing-requests/from-template`;
							options.headers = {
								...(options.headers || {}),
								'Idempotency-Key': idempotencyKey,
							};
							
							const body: any = {
								template_key: templateKey,
								chain,
								recipients,
							};
							if (title) body.title = title;
							if (message) body.message = message;
							if (description) body.description = description;
							options.body = body;
						}
					} else if (operation === 'cancel') {
						options.method = 'POST';
						const assignmentKey = sanitizeIdentifier(this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key');
						options.url = `${baseUrl}/api/v1/api/signing-requests/${assignmentKey}/cancel`;
						options.body = getBodyWithApiKey();
					} else if (operation === 'delete') {
						options.method = 'DELETE';
						const assignmentKey = sanitizeIdentifier(this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key');
						options.url = `${baseUrl}/api/v1/api/signing-requests/${assignmentKey}`;
					} else if (operation === 'updateRecipientEmail') {
						options.method = 'PATCH';
						const assignmentKey = sanitizeIdentifier(this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key');
						const old_email = this.getNodeParameter('oldEmail', i) as string;
						const new_email = this.getNodeParameter('newEmail', i) as string;
						options.url = `${baseUrl}/api/v1/api/signing-requests/${assignmentKey}/recipients/email`;
						options.body = {
							old_email,
							new_email,
						};
					}
				} else if (resource === 'template') {
					options.method = 'GET';
					if (operation === 'get') {
						const templateKey = sanitizeIdentifier(this.getNodeParameter('templateKey', i) as string, 'Template Key');
						options.url = `${baseUrl}/api/v1/api/templates/${templateKey}`;
					} else {
						options.url = `${baseUrl}/api/v1/api/templates`;
					}
				}

				const responseData = await this.helpers.requestWithAuthentication.call(
					this,
					'esignlyModernApi',
					options,
				);

				let executionData;
				
				if (resource === 'signingRequest' && operation === 'download') {
					const headerDisposition = responseData.headers['content-disposition'] || '';
					let fileName = 'document.pdf';
					const match = headerDisposition.match(/filename="?([^"]+)"?/);
					if (match) {
						fileName = match[1];
					}
					const binaryData = await this.helpers.prepareBinaryData(responseData.body, fileName);
					executionData = this.helpers.constructExecutionMetaData(
						[{
							json: { success: true },
							binary: { data: binaryData },
						}],
						{ itemData: { item: i } },
					);
				} else {
					executionData = this.helpers.constructExecutionMetaData(
						this.helpers.returnJsonArray([responseData]),
						{ itemData: { item: i } },
					);
				}
				
				returnData.push(...executionData);
				
			} catch (error: any) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: error.message } });
					continue;
				}
				
				if (error.response) {
					// It's an API error
					let apiMessage = error.message;
					const body = error.response.body;
					let apiCode = error.statusCode || error.response.statusCode;
					
					// Try parsing different formats
					if (body && typeof body === 'object') {
						if (body.error?.message) {
							apiMessage = `eSignly API Error: ${body.error.message}`;
							apiCode = body.error.code || apiCode;
						} else if (body.message) {
							apiMessage = `eSignly API Error: ${body.message}`;
							apiCode = body.code || apiCode;
						} else {
							apiMessage = `eSignly API Error: ${JSON.stringify(body)}`;
						}
					} else if (typeof body === 'string' && body.trim() !== '') {
						apiMessage = `eSignly API Error: ${body}`;
					}
					
					// Handle specific auth cases
					if (apiCode === 401) {
						apiMessage = `eSignly authentication failed: ${body?.error?.message || body?.message || 'Invalid API key.'}`;
					}

					// Create a JsonObject representation of the error
					const errorObject = {
						message: apiMessage,
						code: apiCode,
						body: body,
						httpCode: error.statusCode || error.response.statusCode,
						name: 'eSignlyError'
					};

					throw new NodeApiError(this.getNode(), errorObject as any, { message: apiMessage, itemIndex: i });
				}
				
				// Fallback for network timeouts, DNS failures, or local node config errors
				const fallbackMessage = error.message?.includes('ENOTFOUND') 
					? 'Unable to connect to eSignly API.'
					: error.message;
					
				throw new NodeOperationError(this.getNode(), fallbackMessage, { itemIndex: i });
			}
		}

		return [returnData];
	}

	methods = {
		loadOptions: {
			async getTemplates(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				try {
					const credentials = await this.getCredentials('esignlyModernApi');
					const baseUrl = ((credentials.baseUrl as string) || 'https://acc.esignly.com').replace(/\/+$/, '');
					const apiKey = credentials.apiKey as string;

					const response = await this.helpers.httpRequest({
						method: 'GET',
						url: `${baseUrl}/api/v1/api/templates`,
						headers: {
							Authorization: `Bearer ${apiKey}`,
							'X-Api-Key': apiKey,
						},
						json: true,
					});

					const templates = response?.templates || (Array.isArray(response) ? response : []);
					const returnData: INodePropertyOptions[] = [];

					for (const t of templates) {
						const name = t.title || t.name || t.template_key || 'Untitled Template';
						const value = t.template_key || t.id;
						const roleNames = Array.isArray(t.roles)
							? t.roles.map((r: any) => r.name || r).join(', ')
							: '';
						const description = roleNames ? `Roles: ${roleNames}` : undefined;

						returnData.push({
							name,
							value,
							description,
						});
					}

					return returnData;
				} catch (error) {
					return [];
				}
			},
		},
		resourceMapping: {
			async getTemplateRoles(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
				let templateKey = '';
				try {
					templateKey = sanitizeIdentifier((this.getNodeParameter('templateKey', '') as string) || '', 'Template Key');
				} catch (e) {
					templateKey = '';
				}

				if (!templateKey) {
					return { fields: [] };
				}

				try {
					const credentials = await this.getCredentials('esignlyModernApi');
					const baseUrl = ((credentials.baseUrl as string) || 'https://acc.esignly.com').replace(/\/+$/, '');
					const apiKey = credentials.apiKey as string;

					const response = await this.helpers.httpRequest({
						method: 'GET',
						url: `${baseUrl}/api/v1/api/templates/${templateKey}`,
						headers: {
							Authorization: `Bearer ${apiKey}`,
							'X-Api-Key': apiKey,
						},
						json: true,
					});

					const template = response?.template || response;
					const roles = Array.isArray(template?.roles)
						? template.roles
						: (Array.isArray(template?.signer_roles) ? template.signer_roles : []);

					const fields: ResourceMapperField[] = [];

					for (const roleObj of roles) {
						const roleName = typeof roleObj === 'string' ? roleObj : (roleObj.name || roleObj.role || 'Signer');
						const safeRoleKey = encodeURIComponent(roleName);

						fields.push({
							id: `role___${safeRoleKey}___name`,
							displayName: `${roleName} - Name`,
							required: true,
							display: true,
							type: 'string',
							defaultMatch: false,
						});

						fields.push({
							id: `role___${safeRoleKey}___email`,
							displayName: `${roleName} - Email`,
							required: true,
							display: true,
							type: 'string',
							defaultMatch: false,
						});
					}

					return { fields };
				} catch (error) {
					return { fields: [] };
				}
			},
		},
	};
}

