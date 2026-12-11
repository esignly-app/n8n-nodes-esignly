import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class EsignlyModernApi implements ICredentialType {
	name = 'esignlyModernApi';
	displayName = 'eSignly Modern API';
	documentationUrl = 'https://esignly.com';
	icon = { light: 'file:esignly.svg', dark: 'file:esignly.svg' } as const;
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			description: 'The API Key for eSignly',
		},
		{
			displayName: 'Environment',
			name: 'baseUrl',
			type: 'options',
			options: [
				{
					name: 'Live Server (acc.esignly.com)',
					value: 'https://acc.esignly.com',
				},
			],
			default: 'https://acc.esignly.com',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
				'X-Api-Key': '={{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/api/v1/api/templates',
			method: 'GET',
		},
	};
}
