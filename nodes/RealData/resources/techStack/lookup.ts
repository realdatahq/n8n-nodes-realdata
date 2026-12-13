import type { INodeProperties } from 'n8n-workflow';

const showOnlyForLookup = {
	operation: ['lookup'],
	resource: ['techStack'],
};

export const lookupDescription: INodeProperties[] = [
	{
		displayName: 'Domain',
		name: 'domain',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'stripe.com',
		description:
			'The website domain to look up. Each successful lookup uses one lookup from your pack; invalid domains and unreachable sites are not counted. Results are cached per domain for 7 days.',
		displayOptions: {
			show: showOnlyForLookup,
		},
		routing: {
			send: {
				type: 'query',
				property: 'domain',
			},
		},
	},
];
