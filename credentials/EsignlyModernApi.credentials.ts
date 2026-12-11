import {
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class EsignlyModernApi implements ICredentialType {
	name = 'esignlyModernApi';
	displayName = 'eSignly Modern API';
	documentationUrl = 'https://esignly.com';
	icon = 'file:esignly.svg' as const;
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

	async authenticate(this: any, credentials: any, requestOptions: any) {
		requestOptions.headers = requestOptions.headers || {};
		requestOptions.headers['Authorization'] = `Bearer ${credentials.apiKey}`;
		requestOptions.headers['X-Api-Key'] = `${credentials.apiKey}`;
		return requestOptions;
	}

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/api/v1/api/templates',
			method: 'GET',
		},
	};
}
