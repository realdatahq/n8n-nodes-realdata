import { NodeConnectionTypes, type INodeType, type INodeTypeDescription } from 'n8n-workflow';
import { techStackDescription } from './resources/techStack';
import { companyListDescription } from './resources/companyList';
import { bulkJobDescription } from './resources/bulkJob';
import { accountDescription } from './resources/account';

export class RealData implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Real Data',
		name: 'realData',
		icon: { light: 'file:../../icons/realdata.svg', dark: 'file:../../icons/realdata.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Look up the technologies a website uses, list companies using a technology, and find sites that added or removed one, with the Real Data Tech Stack API',
		defaults: {
			name: 'Real Data',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'realDataApi',
				required: true,
			},
		],
		requestDefaults: {
			baseURL: 'https://realdatahq.com',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
			},
		},
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
					},
					{
						name: 'Bulk Job',
						value: 'bulkJob',
					},
					{
						name: 'Company List',
						value: 'companyList',
					},
					{
						name: 'Tech Stack',
						value: 'techStack',
					},
				],
				default: 'techStack',
			},
			...techStackDescription,
			...companyListDescription,
			...bulkJobDescription,
			...accountDescription,
		],
	};
}
