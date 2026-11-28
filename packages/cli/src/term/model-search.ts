// MODEL SEARCH ----------------------------------------------------------------

export interface ModelSearchItem {
	id: string;
	provider: string;
	name?: string;
}

// search text

export function getModelSearchText(item: ModelSearchItem): string {
	const { id, provider } = item;
	const name = item.name ? ` ${item.name}` : "";
	return `${provider}/${id} ${id}${name}`;
}
