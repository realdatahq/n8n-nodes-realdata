import type { INodeProperties } from 'n8n-workflow';

const showOnlyForBulkJob = {
	resource: ['bulkJob'],
};

const jobIdField = (operation: string): INodeProperties => ({
	displayName: 'Job ID',
	name: 'jobId',
	type: 'string',
	required: true,
	default: '',
	placeholder: 'job_0123456789abcdef01234567',
	description: 'The ID returned when the bulk job was created',
	displayOptions: {
		show: {
			...showOnlyForBulkJob,
			operation: [operation],
		},
	},
});

export const bulkJobDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: showOnlyForBulkJob,
		},
		options: [
			{
				name: 'Create',
				value: 'create',
				description:
					'Start a bulk job of up to 10,000 domains. Uses 1 lookup per domain we could look up.',
				action: 'Create a bulk job',
				routing: {
					request: {
						method: 'POST',
						url: '/api/v1/techstack/bulk',
					},
				},
			},
			{
				name: 'Get Results',
				value: 'getResults',
				description: 'Get the finished items of a bulk job. Uses no lookups.',
				action: 'Get bulk job results',
				routing: {
					request: {
						method: 'GET',
						url: '=/api/v1/techstack/bulk/{{ toPathSegment($parameter.jobId) }}/results',
					},
				},
			},
			{
				name: 'Get Status',
				value: 'getStatus',
				description:
					'Get the status of a bulk job. Each call also looks up the next 10 domains of an open job.',
				action: 'Get bulk job status',
				routing: {
					request: {
						method: 'GET',
						url: '=/api/v1/techstack/bulk/{{ toPathSegment($parameter.jobId) }}',
					},
				},
			},
		],
		default: 'create',
	},

	// Create
	{
		displayName: 'Domains',
		name: 'domains',
		type: 'string',
		typeOptions: {
			rows: 6,
		},
		required: true,
		default: '',
		placeholder: 'stripe.com\nshopify.com\nnotion.so',
		description:
			'Domains to look up, one per line or separated by commas. Up to 10,000. Invalid domains, duplicates and unreachable sites are not charged.',
		displayOptions: {
			show: {
				...showOnlyForBulkJob,
				operation: ['create'],
			},
		},
		routing: {
			send: {
				type: 'body',
				property: 'domains',
				value:
					'={{ (Array.isArray($value) ? $value : String($value).split(/[\\s,;]+/)).map(d => String(d).trim()).filter(d => d) }}',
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
			show: {
				...showOnlyForBulkJob,
				operation: ['create'],
			},
		},
		options: [
			{
				displayName: 'Webhook URL',
				name: 'webhookUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/webhook',
				description: 'Optional https URL that gets a signed bulk.completed event when the job ends',
				routing: {
					send: {
						type: 'body',
						property: 'webhookUrl',
					},
				},
			},
		],
	},

	// Get Status
	jobIdField('getStatus'),
	{
		displayName: 'Advance Job',
		name: 'advance',
		type: 'boolean',
		default: true,
		description:
			'Whether to look up the next 10 domains of an open job before answering. Turn off to only read the status.',
		displayOptions: {
			show: {
				...showOnlyForBulkJob,
				operation: ['getStatus'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'advance',
				value: '={{ $value ? undefined : "0" }}',
			},
		},
	},

	// Get Results
	jobIdField('getResults'),
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: {
			minValue: 1,
			maxValue: 1000,
		},
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: {
				...showOnlyForBulkJob,
				operation: ['getResults'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'limit',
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
		description: 'Items to skip, for paging. The answer has nextOffset when more items are ready.',
		displayOptions: {
			show: {
				...showOnlyForBulkJob,
				operation: ['getResults'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'offset',
			},
		},
	},
	{
		displayName: 'Split Items',
		name: 'splitItems',
		type: 'boolean',
		default: true,
		description:
			'Whether to return each domain result as its own item. Turn off to get the full page with job status and nextOffset.',
		displayOptions: {
			show: {
				...showOnlyForBulkJob,
				operation: ['getResults'],
			},
		},
		routing: {
			send: {
				type: 'query',
				property: 'format',
				value: 'json',
			},
			output: {
				postReceive: [
					{
						type: 'rootProperty',
						enabled: '={{$value}}',
						properties: {
							property: 'items',
						},
					},
				],
			},
		},
	},
];
