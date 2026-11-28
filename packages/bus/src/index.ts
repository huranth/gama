// FACETS ----------------------------------------------------------------------

export {
	combineFacetLoaders,
	createFacetHost,
	createRemoteServiceBinding,
	createStaticFacetLoader,
	defineFacet,
	defineService,
	replicatedState,
} from "./api.ts";
export { type CopyJsonOptions, copyJson, isJsonValue } from "./json.ts";
export type { Draft } from "./patch/index.ts";

// PEER ERRORS -----------------------------------------------------------------

export {
	isRemoteServiceErrorCode,
	REMOTE_SERVICE_ERROR_CODES,
	RemoteServiceError,
	type RemoteServiceErrorCode,
} from "./peers/errors.ts";

export {
	createRemoteServiceEndpoint,
	type RemoteServiceEndpoint,
	RemoteServiceProvider,
	type ServiceUpdatePublisher,
} from "./peers/provider.ts";

export {
	createServiceStateDecoder,
	createServiceStateEncoder,
	type ServiceStateDecoder,
	type ServiceStateEncoder,
} from "./peers/state-codec.ts";

export {
	createServiceCatalogueCall,
	createServiceSubscribeCall,
	createServiceUnsubscribeCall,
	decodeServiceControlCall,
	parseServiceCall,
	parseServiceCatalogue,
	parseServiceProviderUpdate,
	parseServiceSubscriptionSnapshot,
	parseWireServiceProviderUpdate,
	parseWireServiceSubscriptionSnapshot,
	type ServiceControlCall,
	type WireServiceInstanceSnapshot,
	type WireServiceMemberSnapshot,
	type WireServiceProviderUpdate,
	type WireServiceSubscriptionSnapshot,
} from "./peers/wire.ts";

export type {
	AttachedReplicatedState,
	Context,
	ContextKey,
	Facet,
	FacetEnvironment,
	FacetHost,
	FacetLoader,
	FacetOptions,
	JsonRepresentation,
	JsonValue,
	LoadedFacets,
	MutableReplicatedState,
	RemoteServiceBinding,
	RemoteServiceBindingOptions,
	RemoteServiceSource,
	RemoteServices,
	RemoteServiceTransport,
	ReplicatedState,
	ReplicatedStateDelivery,
	ReplicatedStateSource,
	ReplicatedStateSourceAttachment,
	ReplicatedStateSourceFrame,
	ReplicatedStateSourceOptions,
	Service,
	ServiceCall,
	ServiceCatalogueEntry,
	ServiceInstanceAddress,
	ServiceInstanceSnapshot,
	ServiceMemberSnapshot,
	ServiceMode,
	ServiceProviderUpdate,
	ServiceSpawner,
	ServiceSubscription,
	ServiceSubscriptionSnapshot,
} from "./types.ts";
