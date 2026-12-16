import {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	ResourceMapperField,
	ResourceMapperFields,
	sleep,
} from 'n8n-workflow';

const BASE_URL = 'https://acc.esignly.com';
const MAX_DOCUMENT_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

interface IRecipientInput {
	name?: string;
	email?: string;
	role?: string;
	kind?: string;
	private_message?: string;
}

interface IFieldInput {
	type?: string;
	page?: string | number;
	recipient_index?: string | number;
	top?: string | number;
	left?: string | number;
	width?: string | number;
	height?: string | number;
	required?: boolean;
	label?: string;
	option1?: string;
	option2?: string;
	additionalOptionsUi?: {
		optionValues?: Array<{ text?: string } | string>;
	};
	optionsUi?: {
		optionValues?: Array<{ text?: string } | string>;
	};
	options?: string | Array<{ text?: string; value?: string } | string>;
}

interface ITemplateRole {
	name?: string;
	role?: string;
}

interface ITemplateRecord {
	id?: string;
	template_key?: string;
	title?: string;
	name?: string;
	roles?: Array<ITemplateRole | string>;
	signer_roles?: Array<ITemplateRole | string>;
}

interface IHttpErrorLike {
	message?: string;
	statusCode?: number;
	response?: {
		statusCode?: number;
		body?: unknown;
	};
}

function generateUUID(): string {
	return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
		const r = (Math.random() * 16) | 0;
		const v = c === 'x' ? r : (r & 0x3) | 0x8;
		return v.toString(16);
	});
}

function sanitizeIdentifier(node: ReturnType<IExecuteFunctions['getNode']>, key: string, name: string, itemIndex?: number): string {
	const cleaned = (key || '').trim();
	if (!cleaned) {
		throw new NodeOperationError(node, `${name} is required.`, { itemIndex });
	}
	if (!/^[a-zA-Z0-9_-]+$/.test(cleaned)) {
		throw new NodeOperationError(node, `Invalid ${name}: contains unsafe characters.`, { itemIndex });
	}
	return cleaned;
}

function validateDocumentUrl(node: ReturnType<IExecuteFunctions['getNode']>, urlStr: string, itemIndex: number): string {
	const trimmed = (urlStr || '').trim();
	if (!trimmed) {
		throw new NodeOperationError(node, 'Document URL cannot be empty.', { itemIndex });
	}
	const urlMatch = trimmed.match(/^(https?:\/\/)?([^/:]+)(:\d+)?(\/.*)?$/i);
	if (!urlMatch) {
		throw new NodeOperationError(node, 'Malformed URL format.', { itemIndex });
	}
	if (!/^https?:\/\//i.test(trimmed)) {
		throw new NodeOperationError(node, 'Document URL must use http or https protocol.', { itemIndex });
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
		throw new NodeOperationError(node, 'Access to local or private network addresses is restricted for security.', {
			itemIndex,
		});
	}
	return trimmed;
}

function fileNameFromUrl(rawUrl: string): string {
	try {
		const clean = rawUrl.split('?')[0].split('#')[0];
		const parts = clean.split('/');
		const last = parts[parts.length - 1];
		return last && last.trim() ? decodeURIComponent(last.trim()) : 'document.pdf';
	} catch {
		return 'document.pdf';
	}
}

export class Esignly implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'eSignly',
		name: 'esignly',
		icon: { light: 'file:esignly.svg', dark: 'file:esignly.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + " " + $parameter["resource"]}}',
		description: 'Consume eSignly API',
		usableAsTool: true,
		defaults: {
			name: 'eSignly',
		},
		credentials: [
			{
				name: 'esignlyModernApi',
				required: true,
			},
		],
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'API Key', value: 'apiKey' },
					{ name: 'Signing Request', value: 'signingRequest' },
					{ name: 'Template', value: 'template' },
				],
				default: 'signingRequest',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['apiKey'] } },
				options: [{ name: 'Preflight', value: 'preflight', action: 'Preflight API key' }],
				default: 'preflight',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['signingRequest'] } },
				options: [
					{ name: 'Cancel', value: 'cancel', description: 'Cancel an active signing request', action: 'Cancel a signing request' },
					{ name: 'Create (Raw)', value: 'create', description: 'Create signing request', action: 'Create a signing request' },
					{ name: 'Create From Template', value: 'createFromTemplate', description: 'Create a signing request from template', action: 'Create a signing request from template' },
					{ name: 'Delete', value: 'delete', description: 'Delete a signing request', action: 'Delete a signing request' },
					{ name: 'Download Document', value: 'download', description: 'Download signed document', action: 'Download a signing request document' },
					{ name: 'Get API Signing Request', value: 'get', description: 'Get full signing request details', action: 'Get a signing request' },
					{ name: 'List API Signing Requests', value: 'list', description: 'Retrieve all API signing requests', action: 'List signing requests' },
					{ name: 'Update Recipient Email', value: 'updateRecipientEmail', description: 'Change the email address of a recipient', action: 'Update recipient email' },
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
					{ name: 'Get API Template Details', value: 'get', description: 'Retrieve template details by key', action: 'Get a template' },
					{ name: 'List API Templates', value: 'list', description: 'Retrieve all available templates', action: 'List templates' },
				],
				default: 'get',
			},
			{
				displayName: 'Payload JSON',
				name: 'body',
				type: 'string',
				required: true,
				typeOptions: { rows: 4 },
				default: '{}',
				displayOptions: {
					show: {
						resource: ['apiKey'],
						operation: ['preflight'],
					},
				},
				description: 'Request payload serialized as a JSON string',
			},
			{
				displayName: 'Document Source',
				name: 'documentSource',
				type: 'options',
				required: true,
				options: [
					{ name: 'Binary Data (From Previous Node)', value: 'binary' },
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
				displayName: 'Template Name or ID',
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
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName: 'Template Name or ID',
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
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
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
				required: true,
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
								displayName: 'Email',
								name: 'email',
								type: 'string',
								placeholder: 'name@email.com',
								default: '',
								required: true,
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
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								required: true,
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
							{
								displayName: 'Role',
								name: 'role',
								type: 'string',
								default: '',
								description: 'Optional role for the signer (e.g. Signer 1)',
							},
						],
					},
				],
			},
			{
				displayName: 'Recipients JSON',
				name: 'recipients',
				type: 'string',
				required: true,
				typeOptions: { rows: 4 },
				default: '[]',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						recipientInputMode: ['json'],
					},
				},
				description: 'JSON array string of recipients for the signing request',
			},
			{
				displayName: 'Field Input Mode',
				name: 'fieldInputMode',
				type: 'options',
				required: true,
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
								displayName: 'Height',
								name: 'height',
								type: 'number',
								default: 50,
							},
							{
								displayName: 'Label',
								name: 'label',
								type: 'string',
								default: '',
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
								displayName: 'Page Number',
								name: 'page',
								type: 'number',
								default: 1,
								required: true,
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
								displayName: 'Required',
								name: 'required',
								type: 'boolean',
								default: true,
							},
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								options: [
									{ name: 'Checkbox', value: 'checkbox' },
									{ name: 'Date Signed', value: 'date' },
									{ name: 'Dropdown', value: 'dropdown' },
									{ name: 'Initials', value: 'initials' },
									{ name: 'Radio Buttons', value: 'radio' },
									{ name: 'Signature', value: 'signature' },
									{ name: 'Stamp', value: 'stamp' },
									{ name: 'Text Field', value: 'text' },
								],
								default: 'signature',
								required: true,
							},
							{
								displayName: 'Width',
								name: 'width',
								type: 'number',
								default: 150,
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
						],
					},
				],
			},
			{
				displayName: 'Fields JSON',
				name: 'fields',
				type: 'string',
				required: true,
				typeOptions: { rows: 4 },
				default: '[]',
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
						fieldInputMode: ['json'],
					},
				},
				description: 'JSON array string of sign fields',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['create'],
					},
				},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description: 'Optional Idempotency Key (UUID) to prevent duplicate requests. If left empty, an automatic UUID will be generated.',
					},
					{
						displayName: 'Message',
						name: 'message',
						type: 'string',
						default: '',
						description: 'Optional message for the signers',
					},
					{
						displayName: 'Polling Timeout (Seconds)',
						name: 'pollingTimeout',
						type: 'number',
						default: 60,
						description: 'Maximum time to wait for document conversion before failing',
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalTemplateFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						resource: ['signingRequest'],
						operation: ['createFromTemplate'],
					},
				},
				options: [
					{
						displayName: 'Chain',
						name: 'chain',
						type: 'boolean',
						default: false,
						description: 'Whether signing should be chained/sequential',
					},
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						default: '',
						description: 'Optional description of the signing request',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description: 'Optional Idempotency Key (UUID) to prevent duplicate requests. If left empty, an automatic UUID will be generated.',
					},
					{
						displayName: 'Message',
						name: 'message',
						type: 'string',
						default: '',
						description: 'Optional message for the signers',
					},
				],
			},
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

				const options: IHttpRequestOptions = {
					url: `${BASE_URL}/api/v1/api/signing-requests`,
					json: true,
					headers: {
						Accept: 'application/json',
						'Content-Type': 'application/json',
					},
				};

				const parseJson = (paramName: string): IDataObject => {
					const val = this.getNodeParameter(paramName, i, '{}') as string | IDataObject;
					if (typeof val === 'string') {
						const trimmed = val.trim();
						if (trimmed === '') {
							return {};
						}
						let parsed: unknown;
						try {
							parsed = JSON.parse(trimmed);
						} catch (error) {
							throw new NodeOperationError(
								this.getNode(),
								`Invalid JSON in "${paramName}": ${error instanceof Error ? error.message : String(error)}`,
								{ itemIndex: i },
							);
						}
						if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
							throw new NodeOperationError(
								this.getNode(),
								`Parameter "${paramName}" must be a valid JSON object.`,
								{ itemIndex: i },
							);
						}
						return parsed as IDataObject;
					}
					if (val && typeof val === 'object' && !Array.isArray(val)) {
						return val;
					}
					throw new NodeOperationError(
						this.getNode(),
						`Parameter "${paramName}" must be a valid JSON object.`,
						{ itemIndex: i },
					);
				};

				if (resource === 'apiKey') {
					options.method = 'POST';
					options.url = `${BASE_URL}/api/v1/api/preflight`;
					options.body = parseJson('body');
				} else if (resource === 'signingRequest') {
					if (operation === 'get') {
						options.method = 'GET';
						const assignmentKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key', i);
						options.url = `${BASE_URL}/api/v1/api/signing-requests/${assignmentKey}`;
					} else if (operation === 'download') {
						options.method = 'GET';
						const assignmentKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key', i);
						options.url = `${BASE_URL}/api/v1/api/signing-requests/${assignmentKey}/document`;
						options.encoding = 'arraybuffer';
						options.returnFullResponse = true;
					} else if (operation === 'list') {
						options.method = 'GET';
						options.url = `${BASE_URL}/api/v1/api/signing-requests`;
					} else if (operation === 'create' || operation === 'createFromTemplate') {
						let recipientsParsed: IRecipientInput[] = [];
						const recipientInputMode = this.getNodeParameter('recipientInputMode', i, 'ui') as string;
						if (recipientInputMode === 'ui') {
							const recipientsUi = this.getNodeParameter('recipientsUi', i, {}) as { recipientValues?: IRecipientInput[] };
							if (recipientsUi?.recipientValues) {
								recipientsParsed = recipientsUi.recipientValues.map((r) => {
									if (!r.email) {
										throw new NodeOperationError(this.getNode(), 'Recipient email is required.', { itemIndex: i });
									}
									if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,}$/.test(r.email)) {
										throw new NodeOperationError(this.getNode(), 'Invalid recipient email address.', { itemIndex: i });
									}
									const rec: IRecipientInput = { name: r.name, email: r.email };
									if (r.role) rec.role = r.role;
									if (r.kind) rec.kind = r.kind;
									if (r.private_message) rec.private_message = r.private_message;
									return rec;
								});
							}
						} else {
							const rawRecipients = this.getNodeParameter('recipients', i, '[]') as string | IRecipientInput[];
							if (typeof rawRecipients === 'string') {
								const trimmed = rawRecipients.trim();
								if (trimmed !== '') {
									let parsed: unknown;
									try {
										parsed = JSON.parse(trimmed);
									} catch (error) {
										throw new NodeOperationError(
											this.getNode(),
											`Invalid JSON in "Recipients JSON": ${error instanceof Error ? error.message : String(error)}`,
											{ itemIndex: i },
										);
									}
									if (!Array.isArray(parsed)) {
										throw new NodeOperationError(
											this.getNode(),
											'Parameter "Recipients JSON" must be a valid JSON array.',
											{ itemIndex: i },
										);
									}
									recipientsParsed = parsed as IRecipientInput[];
								}
							} else if (Array.isArray(rawRecipients)) {
								recipientsParsed = rawRecipients;
							} else {
								throw new NodeOperationError(
									this.getNode(),
									'Parameter "Recipients JSON" must be a valid JSON array.',
									{ itemIndex: i },
								);
							}
						}

						let fieldsParsed: IDataObject[] = [];
						const fieldInputMode = this.getNodeParameter('fieldInputMode', i, 'ui') as string;
						if (fieldInputMode === 'ui') {
							const fieldsUi = this.getNodeParameter('fieldsUi', i, {}) as { fieldValues?: IFieldInput[] };
							if (fieldsUi?.fieldValues) {
								fieldsParsed = fieldsUi.fieldValues.map((fld) => {
									const fieldItem: IDataObject = {
										type: fld.type === 'initial' ? 'initials' : fld.type || 'signature',
										page: parseInt(String(fld.page ?? 1), 10) || 1,
										recipient_index: parseInt(String(fld.recipient_index ?? 0), 10) || 0,
										top: parseInt(String(fld.top ?? 100), 10) || 100,
										left: parseInt(String(fld.left ?? 100), 10) || 100,
										width: parseInt(String(fld.width ?? 150), 10) || 150,
										height: parseInt(String(fld.height ?? 50), 10) || 50,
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
										const o1 = (fld.option1 !== undefined && fld.option1 !== null ? String(fld.option1) : '').trim();
										const o2 = (fld.option2 !== undefined && fld.option2 !== null ? String(fld.option2) : '').trim();
										if (o1) optTexts.push(o1);
										if (o2) optTexts.push(o2);

										if (Array.isArray(fld.additionalOptionsUi?.optionValues)) {
											for (const optItem of fld.additionalOptionsUi.optionValues) {
												const val = (optItem && typeof optItem === 'object' ? optItem.text || '' : String(optItem)).trim();
												if (val) optTexts.push(val);
											}
										}

										if (optTexts.length === 0) {
											if (Array.isArray(fld.optionsUi?.optionValues)) {
												optTexts = fld.optionsUi.optionValues
													.map((o) => (o && typeof o === 'object' ? o.text || '' : String(o)))
													.map((s) => s.trim())
													.filter((s) => s.length > 0);
											} else if (typeof fld.options === 'string') {
												optTexts = fld.options
													.split(',')
													.map((s) => s.trim())
													.filter((s) => s.length > 0);
											} else if (Array.isArray(fld.options)) {
												optTexts = fld.options
													.map((o) => (typeof o === 'string' ? o : o.text || o.value || ''))
													.map((s) => s.trim())
													.filter((s) => s.length > 0);
											}
										}

										if (optTexts.length < 2) {
											throw new NodeOperationError(
												this.getNode(),
												`Field "${String(fieldItem.label || fld.type)}" (${fld.type === 'dropdown' ? 'Dropdown' : 'Radio Buttons'}) must have at least 2 options (Option 1 and Option 2 cannot be removed).`,
												{ itemIndex: i },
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
							const rawFields = this.getNodeParameter('fields', i, '[]') as string | IDataObject[];
							if (typeof rawFields === 'string') {
								const trimmed = rawFields.trim();
								if (trimmed !== '') {
									let parsed: unknown;
									try {
										parsed = JSON.parse(trimmed);
									} catch (error) {
										throw new NodeOperationError(
											this.getNode(),
											`Invalid JSON in "Fields JSON": ${error instanceof Error ? error.message : String(error)}`,
											{ itemIndex: i },
										);
									}
									if (!Array.isArray(parsed)) {
										throw new NodeOperationError(
											this.getNode(),
											'Parameter "Fields JSON" must be a valid JSON array.',
											{ itemIndex: i },
										);
									}
									fieldsParsed = parsed as IDataObject[];
								}
							} else if (Array.isArray(rawFields)) {
								fieldsParsed = rawFields;
							} else {
								throw new NodeOperationError(
									this.getNode(),
									'Parameter "Fields JSON" must be a valid JSON array.',
									{ itemIndex: i },
								);
							}
						}

						if (operation === 'create') {
							const documentSource = this.getNodeParameter('documentSource', i, 'binary') as string;
							let binaryDataBytes: Uint8Array;
							let fileName = 'document.pdf';
							let mimeType = 'application/pdf';

							if (documentSource === 'url') {
								const rawFileUrl = this.getNodeParameter('fileUrl', i, '') as string;
								const fileUrl = validateDocumentUrl(this.getNode(), rawFileUrl, i);
								const resp = (await this.helpers.httpRequest({
									method: 'GET',
									url: fileUrl,
									encoding: 'arraybuffer',
								})) as ArrayBuffer | Uint8Array;
								binaryDataBytes = resp instanceof ArrayBuffer ? new Uint8Array(resp) : resp;
								if (binaryDataBytes.byteLength > MAX_DOCUMENT_FILE_SIZE) {
									throw new NodeOperationError(
										this.getNode(),
										`Downloaded document (${(binaryDataBytes.byteLength / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of 25 MB.`,
										{ itemIndex: i },
									);
								}
								fileName = fileNameFromUrl(fileUrl);
							} else {
								const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
								try {
									const itemBinaryData = this.helpers.assertBinaryData(i, binaryPropertyName);
									const buf = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
									if (buf.length > MAX_DOCUMENT_FILE_SIZE) {
										throw new NodeOperationError(
											this.getNode(),
											`Document size (${(buf.length / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit of 25 MB.`,
											{ itemIndex: i },
										);
									}
									binaryDataBytes = buf;
									fileName = itemBinaryData.fileName || 'document.pdf';
									mimeType = itemBinaryData.mimeType || 'application/pdf';
								} catch (err) {
									const msg =
										err instanceof NodeOperationError
											? err.message
											: `No binary file data found in property "${binaryPropertyName}". Add a "Read/Write Files from Disk" or HTTP Request node returning binary data before this node, or switch Document Source to "File URL".`;
									throw new NodeOperationError(this.getNode(), msg, { itemIndex: i });
								}
							}

							const additionalFields = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
							let idempotencyKey = (additionalFields.idempotencyKey as string) || '';
							if (!idempotencyKey) {
								idempotencyKey = generateUUID();
							}
							const pollingTimeout = (additionalFields.pollingTimeout as number) ?? 60;
							const title = this.getNodeParameter('title', i, '') as string;
							const message = (additionalFields.message as string) || '';
							const recipients = recipientsParsed;
							const fields = fieldsParsed;

							const uploadBody = new FormData();
							uploadBody.append(
								'document',
								new Blob([binaryDataBytes], { type: mimeType }),
								fileName,
							);
							uploadBody.append('title', title);
							if (message) uploadBody.append('message', message);
							uploadBody.append('recipients', JSON.stringify(recipients));
							uploadBody.append('fields', JSON.stringify(fields));

							const uploadOptions: IHttpRequestOptions = {
								method: 'POST',
								url: `${BASE_URL}/api/v1/api/signing-requests`,
								headers: {
									'Idempotency-Key': idempotencyKey,
								},
								body: uploadBody,
								json: true,
							};

							const uploadResponse = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								'esignlyModernApi',
								uploadOptions,
							)) as {
								status_url?: string;
								document_key?: string;
								document_conversion?: { status_url?: string; document_key?: string };
							};

							let statusUrl = uploadResponse.status_url || uploadResponse.document_conversion?.status_url;
							const documentKey = uploadResponse.document_key || uploadResponse.document_conversion?.document_key;

							if (!statusUrl || !documentKey) {
								throw new NodeOperationError(
									this.getNode(),
									`Step 1 failed: Missing keys in response. Response: ${JSON.stringify(uploadResponse)}`,
									{ itemIndex: i },
								);
							}

							if (statusUrl.startsWith('/')) {
								statusUrl = `${BASE_URL}${statusUrl}`;
							}

							let isSuccess = false;
							const startTime = Date.now();
							while (!isSuccess) {
								if (Date.now() - startTime > pollingTimeout * 1000) {
									throw new NodeOperationError(
										this.getNode(),
										`Polling timeout reached after ${pollingTimeout} seconds.`,
										{ itemIndex: i },
									);
								}
								await sleep(5000);

								const pollResponse = (await this.helpers.httpRequestWithAuthentication.call(
									this,
									'esignlyModernApi',
									{ method: 'GET', url: statusUrl, json: true },
								)) as { document_conversion?: { status?: string } };

								const status = pollResponse?.document_conversion?.status;
								if (status === 'success') {
									isSuccess = true;
								} else if (status === 'failed') {
									throw new NodeOperationError(this.getNode(), 'Document conversion failed on server.', {
										itemIndex: i,
									});
								}
							}

							const finalizeBody = new FormData();
							finalizeBody.append('title', title);
							if (message) finalizeBody.append('message', message);
							finalizeBody.append('recipients', JSON.stringify(recipients));
							finalizeBody.append('fields', JSON.stringify(fields));
							finalizeBody.append('document_key', documentKey);

							const finalizeResponse = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								'esignlyModernApi',
								{
									method: 'POST',
									url: `${BASE_URL}/api/v1/api/signing-requests`,
									headers: { 'Idempotency-Key': idempotencyKey },
									body: finalizeBody,
									json: true,
								},
							)) as IDataObject;

							const executionData = this.helpers.constructExecutionMetaData(
								this.helpers.returnJsonArray([finalizeResponse]),
								{ itemData: { item: i } },
							);
							returnData.push(...executionData);
							continue;
						} else if (operation === 'createFromTemplate') {
							const templateKey = this.getNodeParameter('templateKey', i) as string;
							const title = this.getNodeParameter('title', i, '') as string;
							const additionalFields = this.getNodeParameter('additionalTemplateFields', i, {}) as IDataObject;
							const message = (additionalFields.message as string) || '';
							const description = (additionalFields.description as string) || '';
							const chain = Boolean(additionalFields.chain);
							let idempotencyKey = (additionalFields.idempotencyKey as string) || '';
							if (!idempotencyKey) idempotencyKey = generateUUID();

							let recipients: IRecipientInput[] = [];
							try {
								const templateRolesParam = this.getNodeParameter('templateRoles', i, {}) as {
									value?: IDataObject;
								} & IDataObject;
								const roleValues =
									templateRolesParam && typeof templateRolesParam === 'object' && 'value' in templateRolesParam
										? templateRolesParam.value
										: templateRolesParam;

								if (roleValues && typeof roleValues === 'object') {
									const roleMap: Record<string, { name?: string; email?: string }> = {};
									for (const [key, val] of Object.entries(roleValues)) {
										if (val !== undefined && val !== null && String(val).trim() !== '') {
											const parts = key.split('___');
											if (parts.length === 3 && parts[0] === 'role') {
												const roleName = decodeURIComponent(parts[1]);
												const field = parts[2];
												if (!roleMap[roleName]) roleMap[roleName] = {};
												if (field === 'name') roleMap[roleName].name = String(val).trim();
												if (field === 'email') roleMap[roleName].email = String(val).trim();
											}
										}
									}

									for (const [roleName, data] of Object.entries(roleMap)) {
										if (data.email) {
											if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+[.][a-zA-Z]{2,}$/.test(data.email)) {
												throw new NodeOperationError(
													this.getNode(),
													`Invalid email address "${data.email}" for role "${roleName}".`,
													{ itemIndex: i },
												);
											}
											recipients.push({
												role: roleName,
												name: data.name || data.email,
												email: data.email,
											});
										}
									}
								}
							} catch (e) {
								const msg = e instanceof Error ? e.message : 'Invalid role mapping.';
								throw new NodeOperationError(this.getNode(), msg, { itemIndex: i });
							}

							if (recipients.length === 0 && recipientsParsed.length > 0) {
								recipients = recipientsParsed;
							}

							if (recipients.length === 0) {
								throw new NodeOperationError(
									this.getNode(),
									'Please provide recipient details (Name and Email) for the roles defined in the template.',
									{ itemIndex: i },
								);
							}

							options.method = 'POST';
							options.url = `${BASE_URL}/api/v1/api/signing-requests/from-template`;
							options.headers = {
								...(options.headers || {}),
								'Idempotency-Key': idempotencyKey,
							};

							const body: IDataObject = {
								template_key: templateKey,
								chain,
								recipients: recipients as unknown as IDataObject[],
							};
							if (title) body.title = title;
							if (message) body.message = message;
							if (description) body.description = description;
							options.body = body;
						}
					} else if (operation === 'cancel') {
						options.method = 'POST';
						const assignmentKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key', i);
						options.url = `${BASE_URL}/api/v1/api/signing-requests/${assignmentKey}/cancel`;
						options.body = {};
					} else if (operation === 'delete') {
						options.method = 'DELETE';
						const assignmentKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key', i);
						options.url = `${BASE_URL}/api/v1/api/signing-requests/${assignmentKey}`;
					} else if (operation === 'updateRecipientEmail') {
						options.method = 'PATCH';
						const assignmentKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('assignmentKey', i) as string, 'Assignment Key', i);
						const old_email = this.getNodeParameter('oldEmail', i) as string;
						const new_email = this.getNodeParameter('newEmail', i) as string;
						options.url = `${BASE_URL}/api/v1/api/signing-requests/${assignmentKey}/recipients/email`;
						options.body = { old_email, new_email };
					}
				} else if (resource === 'template') {
					options.method = 'GET';
					if (operation === 'get') {
						const templateKey = sanitizeIdentifier(this.getNode(), this.getNodeParameter('templateKey', i) as string, 'Template Key', i);
						options.url = `${BASE_URL}/api/v1/api/templates/${templateKey}`;
					} else {
						options.url = `${BASE_URL}/api/v1/api/templates`;
					}
				}

				const responseData = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'esignlyModernApi',
					options,
				);

				let executionData: INodeExecutionData[];

				if (resource === 'signingRequest' && operation === 'download') {
					const fullResp = responseData as { headers?: Record<string, string>; body: Uint8Array };
					const headerDisposition = fullResp.headers?.['content-disposition'] || '';
					let fileName = 'document.pdf';
					const match = headerDisposition.match(/filename="?([^"]+)"?/);
					if (match) {
						fileName = match[1];
					}
					const binaryData = await this.helpers.prepareBinaryData(Buffer.from(fullResp.body), fileName);
					executionData = this.helpers.constructExecutionMetaData(
						[
							{
								json: { success: true },
								binary: { data: binaryData },
							},
						],
						{ itemData: { item: i } },
					);
				} else {
					executionData = this.helpers.constructExecutionMetaData(
						this.helpers.returnJsonArray([responseData as IDataObject]),
						{ itemData: { item: i } },
					);
				}

				returnData.push(...executionData);
			} catch (rawError: unknown) {
				if (rawError instanceof NodeOperationError) {
					if (this.continueOnFail()) {
						returnData.push({ json: { error: rawError.message }, pairedItem: { item: i } });
						continue;
					}
					throw new NodeOperationError(this.getNode(), rawError.message, { itemIndex: i });
				}
				if (rawError instanceof NodeApiError) {
					if (this.continueOnFail()) {
						returnData.push({ json: { error: rawError.message }, pairedItem: { item: i } });
						continue;
					}
					throw new NodeApiError(this.getNode(), rawError as unknown as JsonObject, {
						message: rawError.message,
						itemIndex: i,
					});
				}

				const error = rawError as IHttpErrorLike;
				const baseMessage = error?.message || 'Unknown error';
				if (this.continueOnFail()) {
					returnData.push({ json: { error: baseMessage }, pairedItem: { item: i } });
					continue;
				}

				if (error?.response) {
					let apiMessage = baseMessage;
					const body = error.response.body as IDataObject | string | undefined;
					let apiCode: string | number | undefined = error.statusCode || error.response.statusCode;

					if (body && typeof body === 'object') {
						const nestedErr = body.error as IDataObject | undefined;
						if (nestedErr?.message) {
							apiMessage = `eSignly API Error: ${String(nestedErr.message)}`;
							apiCode = (nestedErr.code as string | number) || apiCode;
						} else if (body.message) {
							apiMessage = `eSignly API Error: ${String(body.message)}`;
							apiCode = (body.code as string | number) || apiCode;
						} else {
							apiMessage = `eSignly API Error: ${JSON.stringify(body)}`;
						}
					} else if (typeof body === 'string' && body.trim() !== '') {
						apiMessage = `eSignly API Error: ${body}`;
					}

					if (apiCode === 401) {
						const authDetail =
							body && typeof body === 'object'
								? String((body.error as IDataObject | undefined)?.message || body.message || 'Invalid API key.')
								: 'Invalid API key.';
						apiMessage = `eSignly authentication failed: ${authDetail}`;
					}

					const errorObject: JsonObject = {
						message: apiMessage,
						code: apiCode ?? null,
						body: (body as JsonObject) ?? null,
						httpCode: error.statusCode || error.response.statusCode || null,
						name: 'eSignlyError',
					};

					throw new NodeApiError(this.getNode(), errorObject, { message: apiMessage, itemIndex: i });
				}

				const fallbackMessage = baseMessage.includes('ENOTFOUND')
					? 'Unable to connect to eSignly API.'
					: baseMessage;

				throw new NodeOperationError(this.getNode(), fallbackMessage, { itemIndex: i });
			}
		}

		return [returnData];
	}

	methods = {
		loadOptions: {
			async getTemplates(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				try {
					const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'esignlyModernApi', {
						method: 'GET',
						url: `${BASE_URL}/api/v1/api/templates`,
						json: true,
					})) as { templates?: ITemplateRecord[] } | ITemplateRecord[];

					const templates = Array.isArray(response) ? response : response?.templates || [];
					const returnData: INodePropertyOptions[] = [];

					for (const t of templates) {
						const name = t.title || t.name || t.template_key || 'Untitled Template';
						const value = t.template_key || t.id || '';
						const roleNames = Array.isArray(t.roles)
							? t.roles.map((r) => (typeof r === 'string' ? r : r.name || '')).filter(Boolean).join(', ')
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
					throw new NodeApiError(this.getNode(), error as JsonObject);
				}
			},
		},
		resourceMapping: {
			async getTemplateRoles(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
				const rawTemplateKey = ((this.getNodeParameter('templateKey', '') as string) || '').trim();
				if (!rawTemplateKey) {
					return { fields: [] };
				}

				const templateKey = sanitizeIdentifier(this.getNode(), rawTemplateKey, 'Template Key');

				try {
					const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'esignlyModernApi', {
						method: 'GET',
						url: `${BASE_URL}/api/v1/api/templates/${templateKey}`,
						json: true,
					})) as { template?: ITemplateRecord } | ITemplateRecord;

					const template = (response && 'template' in response && response.template
						? response.template
						: response) as ITemplateRecord;
					const roles = Array.isArray(template?.roles)
						? template.roles
						: Array.isArray(template?.signer_roles)
							? template.signer_roles
							: [];

					const fields: ResourceMapperField[] = [];

					for (const roleObj of roles) {
						const roleName =
							typeof roleObj === 'string' ? roleObj : roleObj.name || roleObj.role || 'Signer';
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
					throw new NodeApiError(this.getNode(), error as JsonObject);
				}
			},
		},
	};
}
