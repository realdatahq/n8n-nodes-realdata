import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class RealDataApi implements ICredentialType {
	name = 'realDataApi';

	displayName = 'Real Data API';

	icon: Icon = { light: 'file:../icons/realdata.svg', dark: 'file:../icons/realdata.dark.svg' };

	documentationUrl = 'https://realdatahq.com/docs/tech-stack-api';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'rd_...',
			description:
				'Your Real Data API key (starts with rd_). Keys come with a paid lookup pack: buy one at https://realdatahq.com/tech-stack-api#packs and the key shows once right after payment.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'x-api-key': '={{$credentials.apiKey}}',
			},
		},
	};

	// GET /api/v1/usage never uses lookups. A wrong key answers 401.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://realdatahq.com',
			url: '/api/v1/usage',
			method: 'GET',
		},
	};
}
