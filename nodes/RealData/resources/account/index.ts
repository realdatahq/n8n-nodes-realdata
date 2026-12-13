import type { INodeProperties } from 'n8n-workflow';

export const accountDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['account'],
			},
		},
		options: [
			{
				name: 'Get Usage',
				value: 'getUsage',
				description: 'Get the lookups used and left on your key. This call uses no lookups.',
				action: 'Get key usage',
				routing: {
					request: {
						method: 'GET',
						url: '/api/v1/usage',
					},
				},
			},
		],
		default: 'getUsage',
	},
];
