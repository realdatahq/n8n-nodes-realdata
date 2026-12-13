import type { INodeProperties } from 'n8n-workflow';

const showOnlyForGetChanges = {
	operation: ['getChanges'],
	resource: ['techStack'],
};

export const getChangesDescription: INodeProperties[] = [
	{
		displayName: 'Search By',
		name: 'searchBy',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Technology',
				value: 'tech',
				description: 'Domains that added or removed one technology',
			},
			{
				name: 'Domain',
				value: 'domain',
				description: 'Every change seen on one domain',
			},
		],
		default: 'tech',
		displayOptions: {
			show: showOnlyForGetChanges,
		},
	},
	{
		displayName: 'Technology',
		name: 'tech',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'Intercom',
		description: 'Technology or SaaS account name, for example Intercom or HubSpot',
		displayOptions: {
			show: {
				...showOnlyForGetChanges,
				searchBy: ['tech'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'tech',
			},
		},
	},
	{
		displayName: 'Domain',
		name: 'changesDomain',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'acme.com',
		description: 'The domain whose changes you want',
		displayOptions: {
			show: {
				...showOnlyForGetChanges,
				searchBy: ['domain'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'domain',
			},
		},
	},
	{
		displayName: 'Change',
		name: 'change',
		type: 'options',
		options: [
			{
				name: 'Removed',
				value: 'removed',
				description: 'Sites that stopped using the technology',
			},
			{
				name: 'Added',
				value: 'added',
				description: 'Sites that started using the technology',
			},
		],
		default: 'removed',
		displayOptions: {
			show: showOnlyForGetChanges,
		},
		routing: {
			send: {
				type: 'query',
				property: 'change',
			},
		},
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: {
			minValue: 1,
			maxValue: 100,
		},
		default: 50,
		description: 'Max number of results to return',
		hint: 'Each returned row uses 10 lookups; an answer with no rows uses none',
		displayOptions: {
			show: showOnlyForGetChanges,
		},
		routing: {
			send: {
				type: 'query',
				property: 'limit',
			},
		},
	},
	{
		displayName: 'Split Rows Into Items',
		name: 'splitRows',
		type: 'boolean',
		default: true,
		description:
			'Whether to return each changed domain as its own item. Turn off to get the full answer with counts, coverage and usage.',
		displayOptions: {
			show: showOnlyForGetChanges,
		},
		routing: {
			output: {
				postReceive: [
					{
						type: 'rootProperty',
						enabled: '={{$value}}',
						properties: {
							property: 'rows',
						},
					},
				],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: showOnlyForGetChanges,
		},
		options: [
			{
				displayName: 'Confidence',
				name: 'confidence',
				type: 'options',
				options: [
					{
						name: 'Confirmed',
						value: 'confirmed',
						description: 'Only changes seen on 2 checks in a row',
					},
					{
						name: 'Any',
						value: 'any',
						description: 'Also changes seen on a single check',
					},
				],
				default: 'confirmed',
				routing: {
					send: {
						type: 'query',
						property: 'confidence',
					},
				},
			},
			{
				displayName: 'Offset',
				name: 'offset',
				type: 'number',
				typeOptions: {
					minValue: 0,
				},
				default: 0,
				description: 'Rows to skip, for paging',
				routing: {
					send: {
						type: 'query',
						property: 'offset',
					},
				},
			},
			{
				displayName: 'Since',
				name: 'since',
				type: 'string',
				default: '',
				placeholder: '2026-11-01',
				description: 'Start date as YYYY-MM-DD. Defaults to 30 days ago.',
				routing: {
					send: {
						type: 'query',
						property: 'since',
					},
				},
			},
			{
				displayName: 'Until',
				name: 'until',
				type: 'string',
				default: '',
				placeholder: '2026-12-01',
				description: 'End date as YYYY-MM-DD',
				routing: {
					send: {
						type: 'query',
						property: 'until',
					},
				},
			},
		],
	},
];
