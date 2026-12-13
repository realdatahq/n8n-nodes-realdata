import type { INodeProperties } from 'n8n-workflow';
import { lookupDescription } from './lookup';
import { getChangesDescription } from './getChanges';

const showOnlyForTechStack = {
	resource: ['techStack'],
};

export const techStackDescription: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: showOnlyForTechStack,
		},
		options: [
			{
				name: 'Get Changes',
				value: 'getChanges',
				description:
					'Get domains that added or removed a technology, or every change on one domain, with dates and evidence',
				action: 'Get tech stack changes',
				routing: {
					request: {
						method: 'GET',
						url: '/api/v1/techstack/changes',
					},
				},
			},
			{
				name: 'Look Up Domain',
				value: 'lookup',
				description:
					'Get the technologies, SaaS accounts, email provider, SPF and DMARC of one domain',
				action: 'Look up the tech stack of a domain',
				routing: {
					request: {
						method: 'GET',
						url: '/api/v1/techstack',
					},
				},
			},
		],
		default: 'lookup',
	},
	...lookupDescription,
	...getChangesDescription,
];
