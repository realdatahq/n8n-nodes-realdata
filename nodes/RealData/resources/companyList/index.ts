import type { INodeProperties } from 'n8n-workflow';

const showOnlyForCompanyList = {
	resource: ['companyList'],
};

export const companyListDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: showOnlyForCompanyList,
		},
		options: [
			{
				name: 'Get',
				value: 'get',
				description:
					'Get a CSV download link listing every company in our crawl that uses a technology',
				action: 'Get companies using a technology',
				routing: {
					request: {
						method: 'POST',
						url: '/api/lists/key',
					},
				},
			},
		],
		default: 'get',
	},
	{
		displayName: 'Technology',
		name: 'tech',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'hubspot',
		description:
			'Technology name or list slug, for example hubspot or shopify. See every list at https://realdatahq.com/companies-using. Uses 1 lookup per row, never more than 1,000 lookups per list and key. The answer has a signed CSV link that works for 7 days.',
		displayOptions: {
			show: {
				...showOnlyForCompanyList,
				operation: ['get'],
			},
		},
		routing: {
			send: {
				type: 'body',
				property: 'tech',
			},
		},
	},
];
