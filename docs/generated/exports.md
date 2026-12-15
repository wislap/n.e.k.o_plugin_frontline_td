<!-- 自动生成，勿手改：npm run gen:index -->

# 公共导出清单

## src/audio/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `AudioBackend` | interface | Low-level audio playback port implemented by WebAudioBackend and NoopAudioBackend. |
| `AudioCueId` | type | Canonical procedural one-shot sound cue identifiers across UI, Hub, tactical orders, combat, alerts, and match flow. |
| `AudioDirector` | interface | High-level procedural audio coordinator managing silence gates, buses, quotas, and spatialization. |
| `AudioListenerPose` | interface | Camera-aligned 2D listener pose used for stereo panning and distance culling. |
| `AudioLoopId` | type | Continuous spatialized loop sound identifiers. |
| `AudioPreferences` | interface | Persisted user audio mute and per-bus volume preferences. |
| `createAudioDirector` | function | Creates a pure three-bus audio director bound to an AudioBackend and monotonic clock. |
| `createNoopAudioBackend` | function | Creates a zero-overhead silent AudioBackend used in ?capture= screenshot mode and headless tests. |
| `createWebAudioBackend` | function | Creates a lazy native Web Audio backend with offline recipe pre-baking and three-bus routing. |
| `DEFAULT_AUDIO_PREFERENCES` | const | Default muted until the user opts in via Settings -> Audio. |
| `OneShotRequest` | interface | Spatialized one-shot playback request dispatched from AudioDirector to AudioBackend. |

## src/client/audio-contributions.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `AudioContributionDef` | interface | Declarative client audio contribution registered by a feature or game mode. |
| `AudioCueId` | type | Canonical procedural one-shot sound cue identifiers across UI, Hub, tactical orders, combat, alerts, and match flow. |
| `AudioTickContext` | interface | Per-tick Fog-of-War gated audio context passed to feature and mode AudioContributionDefs. |
| `createAudioTickContext` | function | Builds an AudioTickContext that enforces Fog-of-War visibility on world SFX and loops. |

## src/client/audio-events.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `emitUiAudioCue` | function | Broadcasts a semantic UI or stage audio cue to active runtime subscribers. |
| `subscribeUiAudioCues` | function | Subscribes a runtime listener to semantic UI audio cue broadcasts. |

## src/client/canvas-input.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CanvasInputEnv` | interface |  |
| `CanvasIntentHandlerDef` | interface |  |
| `defineCanvasIntentHandler` | function |  |
| `indexCanvasIntentHandlers` | function |  |

## src/client/contributions.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `sortContributions` | function | Contribution ordering (ADR 0062): features declare contribution lists (scene layers, HUD panels, …), app assembles them. |

## src/content/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ContentDb` | interface |  |
| `loadContent` | function |  |
| `localName` | function | Local name of a content id ('pack:name' → 'name'); ids without a namespace pass through unchanged. |
| `ResolvedMap` | interface |  |
| `ResolvedStoreProfile` | interface |  |
| `ResolvedStructure` | interface |  |
| `ResolvedSurface` | interface |  |
| `ResolvedUnit` | interface |  |
| `ResolvedWeapon` | interface | Damage in milli units, cooldown in ticks, cost/drain amount in milli. |

## src/content/meta.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CampaignProjectDef` | interface |  |
| `composeBaseScenarioSetup` | function |  |
| `ContractKpiDef` | interface |  |
| `ContractKpiMetric` | type |  |
| `FoundryNodeDef` | interface |  |
| `loadMetaCatalog` | function |  |
| `MetaCatalog` | interface |  |
| `ModifierPackDef` | interface |  |
| `ScenarioDef` | interface |  |

## src/core/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `allStatDefs` | function | Return all registered stat definitions sorted ascending by id. |
| `AnySchema` | type |  |
| `checkFootprintTerrain` | function |  |
| `COMMAND_REJECTED` | event def |  |
| `CommandDef` | interface |  |
| `CommandEnvelope` | interface |  |
| `CommandRejectedPayload` | type |  |
| `contentId` | function | For static definitions: throws immediately on an invalid id so typos fail at module load, not at runtime. |
| `ContentId` | type | ADR 0022: content ids and registry keys are 'pack:name'. |
| `createRngState` | function |  |
| `defineCommand` | function |  |
| `defineEvent` | function |  |
| `defineIntent` | function |  |
| `defineSnapshotChannel` | function |  |
| `defineStat` | function | Register a stat definition; idempotent on identical normalized spec, throws on conflict. |
| `distance` | function | Math.sqrt is IEEE correctly-rounded and therefore deterministic (ADR 0006). |
| `EntityHandle` | type |  |
| `EntityId` | type |  |
| `evaluateFootprintTerrain` | function |  |
| `evaluateStat` | function | Evaluate a stat through the 4-stage pipeline: add -> curve(rateBp) -> BigInt mult_bp -> clamp/quantize. |
| `EventDef` | interface |  |
| `EventVisibility` | type |  |
| `FactionId` | type |  |
| `FactionModifierEntry` | interface | Canonicalized faction-level modifier entry stored per domain and exposed in snapshots. |
| `FactionModifierInput` | interface | Input shape for faction-level modifiers from MatchSetup or modifier domain writers. |
| `FactionModifiersChannel` | channel def | Built-in kernel snapshot channel carrying active faction modifiers visible to the observer. |
| `FactionModifiersSnapshot` | interface | Observer-filtered faction modifier snapshot channel payload. |
| `FactionRelation` | type |  |
| `FactionUnlocksChannel` | channel def | Built-in kernel snapshot channel carrying unlocked content ids for the observer faction. |
| `FactionUnlocksSnapshot` | interface | Observer-scoped faction unlock snapshot channel payload. |
| `floorDiv` | function | True floor division (rounds toward -Infinity, unlike Math.trunc division). |
| `FootprintRect` | interface |  |
| `FootprintTerrainView` | interface |  |
| `formatModifierValue` | function | Format a single modifier contribution according to its op and the stat's displayUnit. |
| `getStatDef` | function | Look up a registered stat definition by id. |
| `handleGeneration` | function |  |
| `handleId` | function |  |
| `hashCanonical` | function | Hashes plain data only: null, boolean, number (as f64 bits), string, arrays, TypedArrays (tagged by type), and plain objects (keys sorted). |
| `Infer` | type |  |
| `Inspection` | interface | Read-only per-entity explanation produced by Simulation.inspect: the entity's active modifiers plus every non-null module inspector section. |
| `InspectionModifierEntry` | interface | One active modifier entry reported in Simulation.inspect. |
| `IntentDef` | interface | Intents are like events but always invisible to snapshots and allow exactly one reader. |
| `isContentUnlocked` | function | Check whether content gated by requiresUnlock is unlocked in the snapshot's FactionUnlocksChannel. |
| `isPackId` | function |  |
| `isSurfaceBuildableForClass` | function |  |
| `lnMilli` | function | round(1000 * ln(valueMilli / 1000)) for valueMilli >= 1000, integer-only (no Math.log — ADR 0006): the mantissa is range-reduced to [1, 2) in micro units by repeated halving, then ln(y) = 2·atanh((y−1)/(y+1)) is summed as a fixed-point series. |
| `matchesSubjectTags` | function | Check whether subjectTags satisfies all requiredTags (empty requiredTags always matches). |
| `MILLI` | const |  |
| `ModifierOp` | type | Supported modifier operations in the three-stage stat evaluation pipeline. |
| `NULL_HANDLE` | const |  |
| `overlapsAnyRect` | function |  |
| `packHandle` | function |  |
| `parseContentId` | function |  |
| `readChannel` | function |  |
| `readLayer` | function |  |
| `rectsOverlap` | function |  |
| `rngNextIntBelow` | function | Unbiased integer in [0, n) via rejection sampling; n in 1..2^32. |
| `RngState` | type |  |
| `s` | export | A tiny schema DSL deriving both the TS type and the runtime validator. |
| `Serializable` | type | JSON-like data plus TypedArrays. |
| `SerializableTypedArray` | type |  |
| `Snapshot` | interface |  |
| `SnapshotChannelDef` | interface |  |
| `SnapshotEventEntry` | interface |  |
| `snapshotFactionStat` | function | Evaluate a faction's stat from a snapshot's FactionModifiersChannel, matching optional subjectTags. |
| `StatDef` | interface | Registered immutable stat definition with curve, clamp bounds, and display metadata. |
| `summarizeStatModifiers` | function | Summarize a stat's grouped modifiers across the 3-stage pipeline and net direction. |
| `Tick` | type |  |
| `TICK_MS` | const |  |
| `TICKS_PER_SECOND` | const |  |
| `toFactionId` | function |  |
| `toTick` | function |  |
| `validate` | function |  |

## src/features/capture/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `captureProfileSchema` | const |  |

## src/features/capture/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CaptureCompleted` | event def | Event emitted when a capture point finishes for a faction. |
| `CaptureCompletedPayload` | type | Emitted when a ruin's tug-of-war progress reaches its total under one faction. |
| `CapturePoints` | interface | Per-observer capture points snapshot payload. |
| `CapturePointsChannel` | channel def | Snapshot channel carrying visible capture points for an observer. |
| `CaptureSpeed` | stat def | Capture contribution rate per tick in milli-log units (linear response, floor-quantized, min 0, max 2e9). |

## src/features/capture/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `captureSceneLayers` | const |  |

## src/features/capture/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `captureRuinParts` | function | Injected into construction as a ruin part factory (wired in app): every ruin carries Capture; kind/x/y mirror the Structure fields so the module needs no construction import. |
| `createCaptureModule` | function |  |

## src/features/capture/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `captureInspectorSubjects` | const |  |
| `captureMinimapMarks` | const |  |
| `createCaptureAudioContribution` | function | Creates the capture client audio contribution for capture completions and contested loops. |

## src/features/combat/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `WeaponFireSound` | type | Weapon fire sound identifier consumed by combat UI audio. |
| `weaponSchema` | const | Content schema for unit and structure weapons (ADR 0011, ADR 0074, ADR 0085). |

## src/features/combat/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `AttackDamage` | stat def | Outgoing shot damage in milli hp (linear response, floor-quantized, min 0, max 2e9). |
| `COMBAT_INSPECTOR_ID` | const | Inspector section id for combat entities. |
| `CombatDied` | event def | Event emitted once when an entity's hp reaches <= 0 (visible to all observers). |
| `CombatImpacted` | event def | Event emitted when a scheduled projectile impact resolves (visible to all observers). |
| `CombatInspection` | type | Inspector section payload emitted by frontline_td:combat. |
| `CombatShot` | event def | Event emitted when a weapon fires (visible to all observers). |
| `DamageIntent` | intent def | Damage intent emitted by fire systems and resolved in combat.resolve. |
| `DamagePayload` | type | target = entity handle, amount = milli damage; optional armor pierce, status application, and target energy drain (ADR 0074). |
| `DamageTaken` | stat def | Incoming damage multiplier in milli hp (hyperbolic diminishing returns, floor-quantized, min 0, max 2e9). |
| `DELIVERY_BALLISTIC` | const |  |
| `DELIVERY_HOMING` | const |  |
| `DELIVERY_INSTANT` | const |  |
| `deliveryCodeOf` | function |  |
| `DiedPayload` | type | Emitted once per entity when its hp drops to 0; cleanup-phase readers (movement, construction) release per-entity resources before combat's own despawn runs. |
| `DOMAIN_AIR` | const |  |
| `DOMAIN_GROUND` | const |  |
| `DOMAIN_MASK_BOTH` | const |  |
| `DOMAIN_MASK_GROUND` | const |  |
| `domainCodeOf` | function |  |
| `domainMaskOf` | function |  |
| `FireRate` | stat def | Weapon fire rate in basis points (10000 = 1.0x; linear response, floor-quantized, min 0, max 1_000_000). |
| `HealIntent` | intent def | Bounded proportional HP gain over [fromBp, toBp] (preserves prior combat damage). |
| `HealPayload` | type | Heal/progress-hp gain intent emitted by construction and resolved in combat.heal. |
| `ImpactPayload` | type | Resolved projectile impact payload emitted when a scheduled homing/ballistic impact fires. |
| `MaxHealth` | stat def | Entity maximum health in milli hp (linear response, floor-quantized, min 1, max 2e9). |
| `ShotPayload` | type | Shot tracer endpoints, entity handles, and optional delivery metadata. |
| `SITE_START_HP_BP` | const | Fraction of max HP a construction site starts with before build progress heals the rest. |
| `STATUS_ARMOR_SHRED` | const |  |
| `STATUS_SLOW` | const |  |
| `statusCodeOf` | function |  |
| `WeaponRange` | stat def | Effective weapon range in cells (logarithmic scaling, min 0.5, max 256). |
| `WeaponShotCost` | stat def | Ammo/energy cost per shot in milli units (hyperbolic curve, floor-quantized, min 0, max 2e9). |

## src/features/combat/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `combatSceneLayers` | const |  |

## src/features/combat/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CombatModule` | interface |  |
| `createCombatModule` | function | Create the combat simulation module (fire, impact, resolve, despawn, inspector). |
| `FireRate` | stat def | Weapon fire rate in basis points (10000 = 1.0x; linear response, floor-quantized, min 0, max 1_000_000). |
| `Health` | component def | Entity health component storing current hp, effective max, base max in milli hp, and the last synced modifierEpoch + 1 (0 = force resync). |
| `healthFraction` | function | hp fraction in basis points; entities without Health read as full. |
| `roadSegmentParts` | function | Road-segment parts (E1): flat segment hp and a 0.5-cell hit radius. |
| `structureParts` | function | Combat spawn-part factory for structures (optional Health, Targetable, optional Weapon). |
| `Targetable` | component def | Spawn-only hit shape, spatial domain (0 = ground, 1 = air), and flat milli armor. |
| `unitParts` | function | Combat spawn-part factory for units (Health, Targetable, optional Weapon). |
| `Weapon` | component def | Weapon component for units and defensive structures (ADR 0011, ADR 0074). |

## src/features/combat/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CombatSection` | function |  |
| `createCombatAudioContribution` | function | Creates the combat client audio contribution mapping shots, impacts, and entity deaths. |

## src/features/construction/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `BUILD_CATEGORIES` | const | Build menu category tabs (ADR 0049): structures with a `build` block belong to one of these groups; omitted entries default to 'production'. |
| `BuildCategory` | type |  |
| `STRUCTURE_GLYPHS` | const | Procedural roof tactical glyph badges for structures (ADR 0050). |
| `STRUCTURE_SILHOUETTES` | const | Procedural 3D silhouette shapes for structures (ADR 0050). |
| `structureBaseFields` | const |  |
| `StructureGlyph` | type |  |
| `StructureSilhouette` | type |  |

## src/features/construction/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ActivateCommand` | command def | construction.activate: activate blueprint handles for auto-start. |
| `BuildCost` | stat def | Site material cost scale in basis points (hyperbolic curve, floor-quantized, [0, 1_000_000]). |
| `BuildSpeed` | stat def | Build and demolish work rate in milli-work per tick (linear response, floor-quantized, min 0, max 2e9). |
| `CancelCommand` | command def | construction.cancel: blueprint -> despawn; build site -> salvage of delivered materials; finished building -> demolition. |
| `CONSTRUCTION_INSPECTOR_ID` | const | Inspector section id for construction entities. |
| `ConstructionCompleted` | event def | Event emitted when a construction site completes (visible to the owning issuer). |
| `ConstructionCompletedPayload` | type | Payload emitted when a construction site completes and becomes operational. |
| `ConstructionInspection` | type | Inspector section payload emitted by frontline_td:construction. |
| `ConstructionSalvage` | interface | Per-observer salvage piles table carrying world positions. |
| `ConstructionSiteSlot` | type | Delivered vs required cargo amounts for a single construction site slot. |
| `ConstructionStateName` | type | String state names corresponding to StructuresChannel row states. |
| `ConstructionStructures` | interface | Per-observer structures snapshot table covering blueprints, sites, operational structures, and ruins. |
| `DeactivateCommand` | command def | construction.deactivate: return activated waiting blueprints to dormant reservation. |
| `PlaceCommand` | command def | construction.place: kind is a structure content id; blueprint spawns a reservation instead of a site (activate=true enters STATE_WAITING). |
| `ROAD_SEGMENT_TAGS` | const | Subject tags assigned to road-segment build entities and matched by RoadPanel previews. |
| `RoadSegmentCompleted` | event def | Event emitted when a road segment completes (visible to the owning issuer). |
| `RoadSegmentCompletedPayload` | type | Payload emitted when a road-upgrade segment finishes paving. |
| `RoadSegmentDesc` | interface | Data handed to the injected road-segment parts factories (logistics contributes site slots + FixedAttach, combat Health + Targetable). |
| `RoadWorks` | interface | Per-observer road-works snapshot: live segments plus planned projects. |
| `RoadWorksChannel` | channel def | Snapshot channel carrying live road-build segments and planned road projects per observer. |
| `SalvageChannel` | channel def | Snapshot channel carrying owner-visible salvage refund piles. |
| `SalvageRate` | stat def | Demolition salvage refund multiplier in milli cargo (sigmoid curve, floor-quantized, min 0, max 2e9). |
| `STATE_BLUEPRINT` | const | Structures channel row state: unactivated blueprint reservation. |
| `STATE_DEMOLISHING` | const | Structures channel row state: structure currently being demolished. |
| `STATE_NAMES` | const | Ordered display state names indexed by StructuresChannel state code. |
| `STATE_OPERATIONAL` | const | Structures channel row state: completed operational structure. |
| `STATE_RUIN` | const | Structures channel row state: destroyed capture structure ruin awaiting capture. |
| `STATE_SITE` | const | Structures channel row state: active construction site under construction. |
| `STATE_WAITING` | const | Structures channel row state: activated blueprint waiting on placement blockers. |
| `STRUCT_FLAG_REBUILD` | const |  |
| `StructuresChannel` | channel def | Snapshot channel carrying visible structures and own blueprints per observer. |
| `structureStateName` | function | Converts a numeric StructuresChannel state code into its string state name. |
| `UpgradeLinksCommand` | command def | construction.upgrade_links: order road projects on links between own nodes (a/b are node entity handles); level is a roadLevels index. |
| `WAITING_LOCKED` | const |  |
| `WAITING_NO_VISION` | const |  |
| `WAITING_NONE` | const | Waiting-reason codes packed into StructuresChannel.waitingReason. |
| `WAITING_UNITS_IN_WAY` | const |  |
| `waitingReasonCode` | function |  |
| `waitingReasonName` | function |  |

## src/features/construction/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `acquireSharedSilhouetteGeometries` | function | Reference-counted read-only `SilhouetteGeometries` for non-instanced consumers (Hub `FoundryShowcase` and Battle `GhostPreview`) that never mutate per-mesh attributes on the shared `BufferGeometry` instances. |
| `constructionSceneLayers` | const |  |
| `renderStructureThumbnails` | function |  |

## src/features/construction/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `centeredFootprint` | function | Top-left cell of a footprint centered on (groundX, groundY). |
| `checkFootprint` | function | One pass per check category so the reason precedence is the code order above, independent of which cell fails first. |
| `checkRange` | function |  |
| `classifyCancelSelection` | function | Classify selected handles into cancellable targets, operational buildings that require demolition confirmation, and aggregated demolition refunds. |
| `evaluateFootprintCells` | function |  |
| `evaluatePlacement` | function |  |
| `findOverlappingDraftIdForHandle` | function | Returns the first unflushed draft id overlapping `handle`'s footprint in `snapshot`. |
| `findPausedPlacementAt` | function | Returns the first unflushed draft overlapping (x, y) on the terrain grid. |
| `FOOTPRINT_CODES` | const |  |
| `freedHandlesForSnapshot` | function | Compute handle set queued for cancellation during pause planning: - Pre-completion blueprints/waiting/sites free their cells immediately on resume (excluding buildable capture sites when `db` is supplied). |
| `makePlacementView` | function |  |
| `PlacementRule` | interface |  |
| `PlacementView` | interface |  |
| `RANGE_CODES` | const |  |

## src/features/construction/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `Core` | component def | Core tag: construction-owned flag present only on operational structures whose content sets `core` (added at spawn-complete or on site completion). |
| `createConstructionModule` | function |  |
| `Structure` | component def | A placed structure (site or building); x,y is the footprint top-left, and paidCostBp locks demolition salvage to the BuildCost bp paid at spawn. |
| `StructurePartsFn` | type | Injected structure spawn-part factories (logistics contributes node + store parts; later batches add theirs). |
| `structureStateOf` | function | Structures-channel state for a Structure entity (blueprints have their own rows). |

## src/features/construction/ui/index.tsx

| 名称 | 种类 | 说明 |
|---|---|---|
| `activateSelectedBlueprints` | function |  |
| `constructionCanvasIntents` | const |  |
| `constructionInspectorSubjects` | const |  |
| `constructionMinimapMarks` | const |  |
| `createConstructionAudioContribution` | function | Creates the construction client audio contribution for completions and own-faction structure under-attack alerts. |
| `createConstructionHudPanels` | function |  |
| `deactivateSelectedBlueprints` | function |  |
| `findOwnStructureAt` | function | Own structure whose footprint contains (x, y) — also used by selection's pickAt through the ui index. |
| `findPausedPlacementAt` | function | Returns the first unflushed draft overlapping (x, y) on the terrain grid. |
| `handleDemolishPress` | function |  |
| `PausedPlacement` | interface |  |
| `pickDemolishableByRay` | function |  |
| `rebuildAllBlueprints` | function |  |
| `selectBuildDigitSlot` | function |  |
| `submitOrQueueCancel` | function |  |
| `subscribeGhostSync` | function |  |
| `ThumbnailRenderer` | type |  |
| `useBuildMenuStore` | const |  |
| `usePausePlanStore` | const |  |

## src/features/logistics/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CargoContent` | type |  |
| `cargoSchema` | const |  |
| `LogisticsConfigContent` | type |  |
| `logisticsConfigSchema` | const | Pack-level logistics parameters (single object, not a registry). |
| `lowestBuildableRoadLevel` | function | First road level carrying a build profile (level 0 is the dirt baseline). |
| `nodeProfileSchema` | const | Structure logistics node: connect and service in cells (connect is converted to cost units ×10 by the loader), warehouse marks the faction stock hub. |
| `storeProfileSchema` | const | One CargoStore slot: capacity in units (converted to milli by the loader), an optional per-second rate (negative = upkeep drain) and the export flag that marks the slot as a source shipped to the warehouse. |

## src/features/logistics/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ADJUSTABLE_CLASSES` | const | Classes a faction can reorder; lifeline is always first, reserve then surplus last. |
| `CARGO_CLASSES` | const |  |
| `CARGO_CONSTRUCTION` | const | Cargo slot class codes (CargoStore.cls{i}). |
| `CARGO_PRODUCTION` | const |  |
| `CARGO_RESERVE` | const |  |
| `CARGO_SURPLUS` | const |  |
| `CargoCapacity` | stat def | Cargo store slot capacity in milli (linear response, floor-quantized, [1, MAX_CARGO_MILLI]; ADR 0067). |
| `cargoClassCode` | function |  |
| `CargoClassName` | type |  |
| `ConsumeIntent` | intent def |  |
| `DepositIntent` | intent def |  |
| `LOGISTICS_INSPECTOR_ID` | const | Inspector section id for logistics entities. |
| `LogisticsBurstConsumedEvent` | event def | Stateless per-faction burst consumption event (FoW-scoped to the owning faction) for client-side sliding-window HUD rate smoothing. |
| `LogisticsBurstConsumedPayload` | type |  |
| `LogisticsInspection` | type | Inspector section payload emitted by frontline_td:logistics. |
| `LogisticsLoad` | stat def | Vehicle cargo load per logistics trip in milli (linear response, floor-quantized, [1, 10_000_000]; ADR 0067). |
| `LogisticsNetwork` | interface |  |
| `LogisticsNetworkChannel` | channel def |  |
| `LogisticsSlotInspection` | type | Single CargoStore slot summary inside a logistics inspection. |
| `MAX_CARGO_MILLI` | const |  |
| `ROAD_LAYER_ID` | const | Global road-level layer id (u8): 0 = dirt, >=1 paved level. |
| `RoadLinkKey` | interface | Stable link identity: the normalized pair of endpoint node handles (smaller first). |
| `SERVICE_LAYER_ID` | const | Per-faction coverage layer id (u8, perFaction). |
| `SetPrioritiesCommand` | command def |  |
| `SLOT_EXPORT` | const | CargoStore slot flag bits. |
| `SLOT_FROM_RESERVE` | const |  |
| `SLOT_SITE` | const |  |
| `SLOT_SPAWN_FILLED` | const |  |
| `StoreTransferPayload` | type | Other features only emit these; logistics is the sole reader/resolver. |
| `SupplyUpkeep` | stat def | Passive per-cycle slot consumption magnitude in milli (hyperbolic response, floor-quantized, [0, MAX_CARGO_MILLI]; ADR 0067). |
| `UNMET_DISCONNECTED` | const |  |
| `UNMET_INTERCEPTED` | const |  |
| `UNMET_NO_CAPACITY` | const |  |
| `UNMET_NO_STOCK` | const |  |
| `UNMET_NONE` | const | Unmet-demand reason codes (CargoStore.unmet{i}). |
| `UNMET_NOT_COVERED` | const |  |
| `UNMET_REASONS` | const |  |

## src/features/logistics/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `logisticsSceneLayers` | const |  |

## src/features/logistics/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `extendRoute` | function | Extends a clicked link into a route: from each endpoint greedily pick the incident unselected link with the highest flow (ties by link index), continuing while the candidate flow is >= half the clicked link's flow and the far node is neither a warehouse nor a leaf. |
| `linkIndices` | function | Resolves stored handle pairs to current link indices, dropping keys whose link no longer exists. |
| `linkKey` | function | Node-handle pair of link `index` (smaller handle first), or null when either endpoint handle is unset. |
| `nearestLink` | function | Nearest link whose polyline is within maxDist cells of (x, y); ties resolve by link index. |
| `RoadLinkInfo` | interface |  |
| `sameKey` | function |  |

## src/features/logistics/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `CARGO_SLOTS` | const |  |
| `CargoRead` | type |  |
| `CargoStore` | component def |  |
| `createLogisticsModule` | function |  |
| `EMPTY_CARGO` | const |  |
| `EnergyEmptyModifier` | modifier def |  |
| `EnergyLowModifier` | modifier def | Supply-state modifiers (Stage 3 mult_bp so -10000 blackout cannot be diluted by additive rate_bp buffs; ADR 0067). |
| `exportStoreInit` | function | A CargoStore whose filled slots are pure export buffers (cargo, amt = cap = refund, export flag, since = tick + 1). |
| `Interceptor` | component def | Interception strength (bp) this entity applies to hostile link quotas inside the corridor around link polylines. |
| `isEntityPowerOffline` | function | Live lifeline-energy offline predicate shared by logistics, vision, and construction grants: reads the live non-export lifeline energy slot amount when present (so same-tick allocation/depletion takes effect immediately before tick-end applyStructural), falling back to the PowerOffline tag. |
| `LinkPath` | interface | The upgrade query for construction: the link polyline oriented upstream (warehouse side per the budget-free full tree) -> downstream, per-cell cumulative path cost, the upstream node's handle and the link index. |
| `LogisticsModule` | interface |  |
| `LogisticsNode` | component def | connect: max link path cost in cost units (cell = 10); service: coverage radius in cells; w/h: structure footprint (B1 uses it for link rings). |
| `PowerOffline` | component def | Orthogonal blackout state tag for operational entities whose non-export lifeline energy slot is empty: decouples facility blackout (radar aura revocation, vision cap, blackout KPI telemetry) from combat FireRate PowerOutModifier. |
| `PowerOutModifier` | modifier def |  |
| `readLiveSlot` | function | Read live slot capacity and clamped amount from a CargoStore without waiting for Logistics' Phase-7 epoch sync (ADR 0067 / Phase 1-6 callers). |
| `roadSegmentParts` | function | Road-segment parts (E1): construction-class site slots for the segment's material cost and a FixedAttach pinning it to the project's upstream node. |
| `sget` | function |  |
| `structureHasLifelineEnergy` | function | True when a structure definition declares a non-export lifeline energy slot. |
| `structureParts` | function | Structure spawn parts for the two phases. |
| `unitParts` | function | A unit's declared store profile becomes its CargoStore; the robot's lifeline battery (energy 60, −0.05/s) is defined in the pack. |

## src/features/logistics/ui/index.tsx

| 名称 | 种类 | 说明 |
|---|---|---|
| `createLogisticsAudioContribution` | function | Creates the logistics client audio contribution for own-faction power blackout alerts. |
| `logisticsCanvasIntents` | const |  |
| `logisticsHudPanels` | const |  |
| `logisticsMinimapRasters` | const |  |
| `LogisticsSection` | function |  |
| `nearestLink` | function | Nearest link whose polyline is within maxDist cells of (x, y); ties resolve by link index. |
| `submitRoadOrder` | function |  |
| `useRoadToolStore` | const |  |

## src/features/movement/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `FormationGuideIntent` | intent def | Transient scalar squad cruise speed cap (ADR 0054 / ADR 0057). |
| `MAX_UNIT_WAYPOINTS` | const |  |
| `MoveCommand` | command def |  |
| `MoveIntent` | intent def | Sim-internal order channel (ADR 0008): squads/AI emit these; the resolver validates handle liveness and Mover but not faction (the emitter's responsibility). |
| `MoveOrdered` | event def | Emitted by the MoveCommand handler with the handles it applied (player override — squads drop these members). |
| `MoveOrdersChannel` | channel def |  |
| `MoveOrdersSnapshot` | interface |  |
| `MoveSpeed` | stat def | Unit movement speed stat in integer milli-cells/s (tanh diminishing returns on rate_bp, [0, 20_000]; ADR 0067). |
| `StopIntent` | intent def |  |
| `UnitMoveOrderView` | interface | Per-observer active loose-unit move targets and queued waypoints (ADR 0073). |

## src/features/movement/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createMovementModule` | function |  |
| `effectiveMoveSpeed` | function | Evaluate MoveSpeed in integer milli-cells/s and convert back to cells/tick. |
| `FormationGuide` | component def | Transient scalar squad cruise speed cap (ADR 0054 / ADR 0057). |
| `MoveCommand` | command def |  |
| `Mover` | component def |  |
| `moverComponents` | function | Spawn tuples for a movable entity: callers add Faction/InWorld/UnitKind. |
| `MoveSpeed` | stat def | Unit movement speed stat in integer milli-cells/s (tanh diminishing returns on rate_bp, [0, 20_000]; ADR 0067). |
| `MoveTarget` | component def | One shared pathing goal id + the unit's slot point (cell centre). |
| `Position` | component def |  |

## src/features/pathing/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `buildKnownBlockerGrid` | function | Build a fog-safe KnownGrid using strictly observer-visible structures, fog memories, and local non-blueprint paused placement drafts. |
| `collectKnownSpiralSlots` | function | Mirror of movement/sim/slots.ts:collectSlots + intents.ts on KnownGrid so loose-unit hover previews predict the exact axis-aligned compact block created on right-click. |
| `CorridorSample` | interface |  |
| `isExplored` | function |  |
| `KnownFormationMember` | interface |  |
| `KnownGrid` | interface |  |
| `knownLineWalkable` | function |  |
| `knownPassable` | function |  |
| `predictCorridorRoute` | function | Predict a fog-safe route polyline + corridor width envelope from (startX, startY) to (goalX, goalY). |
| `PredictedCorridorRoute` | interface |  |
| `projectKnownFormationSlots` | function | Project formation ghost footprints onto passable non-overlapping cells around (centerX, centerY) using observer-known passability (mirrors squads/sim projectFormationSlots), isolated by separation layer so ground and air footprints do not displace each other. |

## src/features/pathing/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createPathingModule` | function |  |
| `dijkstra` | function | neighbors(node, visit) must call visit(to, cost) for every outgoing edge. |
| `DIR_ORDER` | const | Neighbour order for direction pick: N, E, S, W, NE, SE, SW, NW. |
| `PathingApi` | interface |  |
| `UNREACHABLE` | const |  |

## src/features/production/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `producerSchema` | const |  |

## src/features/production/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `PRODUCTION_INSPECTOR_ID` | const | Inspector section id for production entities. |
| `PRODUCTION_STATES` | const | Possible producer operational states. |
| `ProductionInspection` | type | Inspector section payload emitted by frontline_td:production. |
| `ProductionSpeed` | stat def | Structure production speed in milli-work per tick (1000 = 1.0x; linear response, floor-quantized, min 0, max 2e9). |
| `ProductionStateName` | type | String state name union derived from PRODUCTION_STATES. |

## src/features/production/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `collectActiveProductionRates` | function | Read-only economic rate summary across all active producers of a faction. |
| `createProductionModule` | function |  |
| `structureParts` | function |  |

## src/features/production/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ProductionSection` | function |  |

## src/features/selection/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `selectionSceneLayers` | const |  |

## src/features/selection/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `selectionCanvasIntents` | const |  |

## src/features/squads/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `MAX_SQUAD_WAYPOINTS` | const |  |
| `SquadsAssign` | command def |  |
| `SquadsChannel` | channel def |  |
| `SquadsCreate` | command def | Payload `units` are entity handles; `squad` is a squad id. |
| `SquadsDisband` | command def |  |
| `SquadsGather` | command def |  |
| `SquadsLaunched` | event def | Emitted when a gathering squad's launchTick arrives and its order becomes advance — the wave has launched. |
| `SquadsOrder` | command def |  |
| `SquadsSetStrength` | command def |  |
| `SquadsSnapshot` | interface |  |
| `SquadView` | interface | Full view of an own squad; hostiles only expose the public fields. |

## src/features/squads/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `squadsSceneLayers` | const |  |

## src/features/squads/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `arrowSpots` | function | Arrowhead positions every `every` waypoints, pointing at the next one. |
| `bannerThreat` | function | Banner summary while any gather is visible: biggest gathering squad's member count and the soonest launch. |
| `collectCommandOverlay` | function |  |
| `CommandHoloFillMesh` | interface |  |
| `CommandPipMarker` | interface |  |
| `CommandRibbonPolyline` | interface |  |
| `CommandWorldLabel` | interface |  |
| `computeFormationLayout` | function | Compute role-ordered local formation offsets (fwd, right) and total formation halfWidth. |
| `createCommandRouteCache` | function |  |
| `FORMATION_PAD` | const | Shared pure squad formation layout math (ADR 0054 / ADR 0073). |
| `gatheringThreats` | function | Hostile squads currently gathering (visible marker + countdown). |
| `routedThreats` | function | Hostile squads with a stored route — gathering waves plus launched waves still en route (order advance until they arrive). |
| `sortFormationMembers` | function |  |

## src/features/squads/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createSquadsModule` | function |  |

## src/features/squads/ui/index.tsx

| 名称 | 种类 | 说明 |
|---|---|---|
| `digitPress` | function | 'select' on a first/different-digit press; 'center' when the same digit is pressed again within `windowMs`. |
| `DigitPress` | interface |  |
| `playerSquadTag` | function |  |
| `squadForDigit` | function | The observer's squad bound to a digit; undefined when none is bound. |
| `squadsAudioContributions` | const | Squads client audio contributions for hostile wave launches and own squad sorties. |
| `squadsCanvasIntents` | const |  |
| `squadsHudPanels` | const |  |
| `squadsMinimapMarks` | const |  |
| `submitMoveOrder` | function |  |
| `subscribeCommandPlanPruning` | function |  |
| `usePauseCommandStore` | const |  |

## src/features/terrain/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `decodeMap` | function |  |
| `MapContent` | type |  |
| `mapSchema` | const |  |
| `MovementClassContent` | type |  |
| `movementClassSchema` | const |  |
| `SurfaceContent` | type |  |
| `surfaceSchema` | const | A class missing from `costs` is impassable on the surface. |
| `SurfaceVisual` | type |  |
| `TerrainGrid` | interface |  |

## src/features/terrain/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `TERRAIN_BLOCKED_LAYER_ID` | const | Legacy layer id kept for non-fog synthetic placement-view tests; the terrain sim module intentionally does not publish this global layer to prevent unfiltered fog-of-war blocker leakage to clients. |
| `TERRAIN_HEIGHT_LAYER_ID` | const | Terrain layer ids: shared by the sim layer defs and the client renderer (render/input may import this file but never sim/). |
| `TERRAIN_SURFACE_LAYER_ID` | const |  |

## src/features/terrain/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `readTerrainHeights` | function |  |
| `terrainSceneLayers` | const |  |
| `warmTerrainPbrAtlas` | function |  |

## src/features/terrain/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `clearanceAnchorCell` | function |  |
| `clearanceAnchorCenter` | function |  |
| `computeApertureProfile` | function | Lookahead corridor aperture profile over already-inset gate half-widths. |
| `CORRIDOR_WIDTH_GROWTH` | const |  |
| `createPassabilityGridView` | function |  |
| `GATE_CLEAR_INSET` | const | Gate half-width inset from measured lateral clearance so lanes clear walls. |
| `gridHeightAt` | function |  |
| `gridInBounds` | function |  |
| `gridIsRamp` | function |  |
| `gridPassable` | function |  |
| `gridSeparationLayer` | function |  |
| `gridStaticPassable` | function |  |
| `gridStepCost` | function |  |
| `heightStepPassable` | function | The 8-neighbour edge rule (ADR 0015): a step is allowed when both cells are passable for the class and either the heights are equal, or \|dh\| = 1 and the LOWER cell is a ramp. |
| `lineWalkableOnGrid` | function | Supercover continuous sub-cell DDA line walk between two world points. |
| `MAX_CORRIDOR_HALF_W` | const |  |
| `MovementClassCapabilities` | interface |  |
| `PassabilityGridData` | interface |  |
| `PassabilityGridView` | interface |  |
| `probeLateralClearance` | function | Ray-probe lateral clearance along unit normal (sxStep, syStep) in 0.5-cell increments. |
| `separationCellKey` | function |  |
| `snapPassableCell` | function | Spiral goal snapping around (goalX, goalY): picks the nearest passable cell (optionally filtered by `accept`, e.g. reachability), breaking ring ties by squared Euclidean distance toward the reference point (refX, refY). |
| `spiralOffsets` | function | Square spiral offsets around (cx,cy), ring by ring, fixed traversal order. |

## src/features/terrain/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createTerrainApi` | function |  |
| `createTerrainModule` | function |  |
| `TerrainApi` | interface |  |

## src/features/terrain/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `terrainInspectorSubjects` | const |  |
| `terrainMinimapRasters` | const |  |

## src/features/units/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `UnitContent` | type |  |
| `unitSchema` | const |  |

## src/features/units/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `DenseUnits` | interface |  |
| `DenseUnitsChannel` | channel def |  |
| `SpawnIntent` | intent def | Spawn a unit of content-id `kind` for `faction` at the nearest passable free cell around (x, y) — the same spiral as start spawning. |
| `UnitsSpawned` | event def | Emitted when the spawned unit's handle is known (same tick as the intent resolves; the entity becomes query-visible next tick). |

## src/features/units/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `unitsSceneLayers` | const |  |

## src/features/units/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createUnitsModule` | function |  |
| `DenseUnits` | interface |  |
| `DenseUnitsChannel` | channel def |  |
| `FactionStart` | interface |  |
| `StartUnit` | interface |  |
| `UnitKind` | component def |  |

## src/features/units/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createUnitsAudioContribution` | function | Creates the units client audio contribution for own-faction unit fabrication rollouts. |
| `unitsInspectorSubjects` | const |  |
| `unitsMinimapMarks` | const |  |

## src/features/vision/content.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `DEFAULT_STRUCTURE_VISION_CELLS` | const |  |
| `DEFAULT_UNIT_VISION_CELLS` | const |  |
| `visionFields` | const |  |
| `visionLandmarkFields` | const |  |

## src/features/vision/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `VISION_STATE_LAYER_ID` | const | Per-faction fog grid layer id. |
| `VisionMemory` | interface | Remembered non-own structure snapshot columns. |
| `VisionMemoryChannel` | channel def | Snapshot channel listing remembered structures whose footprint is not currently visible. |
| `VisionRange` | stat def | Effective sight radius in cells (logarithmic scaling around 10000 bp, floor-quantized, min 1, max 256). |

## src/features/vision/render/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `visionSceneLayers` | const |  |

## src/features/vision/rules/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ExclusionCircle` | interface |  |
| `hostileExcluders` | function | Operational hostile structures carrying an `exclusion` field, merged across row sets (structures channel first, then vision memory rows — memory rows by definition are not currently visible, so they never duplicate a live channel row). |
| `isCellVisible` | function | True when the cell containing position (x, y) is currently visible (layer value 2) to the layer's owner. |
| `StructureRows` | interface | Minimal structure-row shape shared by the structures channel and the vision memory channel (both carry the same columns). |

## src/features/vision/sim/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createVisionModule` | function |  |
| `structureVisionParts` | function | Injected into construction's structureParts (wired in app/). |
| `unitVisionParts` | function | Injected into units' unitParts (wired in app/). |
| `VisionLayer` | layer def |  |

## src/features/vision/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `visionInspectorSubjects` | const |  |
| `visionMinimapMarks` | const |  |
| `visionMinimapRasters` | const |  |

## src/host/display.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `DisplayMode` | type |  |
| `DisplayResult` | interface |  |
| `displayState` | function | Pure synchronous read of the cached display state (safe during React render). |
| `DisplayState` | interface |  |
| `exitDisplayMode` | function |  |
| `initDisplayState` | function |  |
| `onDisplayStateChange` | function |  |
| `requestDisplayMode` | function |  |
| `resetDisplayCacheForTests` | function |  |

## src/host/hub-assets.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `clearAssetCache` | function |  |
| `fetchCachedAssetBytes` | function |  |

## src/host/storage.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `BackupReason` | type |  |
| `BackupRecord` | interface |  |
| `createLocalSaveStorage` | function |  |
| `createNoopSaveStorage` | function |  |
| `isValidSaveId` | function |  |
| `SaveMetaWriteInput` | interface |  |
| `SaveReadResult` | interface |  |
| `SaveSlotInfo` | interface |  |
| `SaveStorage` | interface |  |
| `SaveSummarySnapshot` | interface |  |
| `StorageBackendKind` | type |  |
| `StorageBootstrap` | interface |  |

## src/host/vrm-storage.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `bindVrmAvatarPrefAdapter` | function |  |
| `BuiltinVrmId` | type |  |
| `clearCustomVrm` | function |  |
| `CustomVrmWriteResult` | type |  |
| `DEFAULT_VRM_AVATAR_PREF` | const |  |
| `fetchVrmAssetBytes` | function |  |
| `isValidGlbVrmBytes` | function |  |
| `loadCustomVrm` | function |  |
| `loadVrmAvatarPref` | function |  |
| `MAX_CUSTOM_VRM_BYTES` | const |  |
| `readLegacyVrmAvatarPref` | function |  |
| `sanitizeVrmAvatarPref` | function |  |
| `saveCustomVrm` | function |  |
| `saveCustomVrmDetailed` | function |  |
| `saveVrmAvatarPref` | function |  |
| `StoredVrmAvatarPref` | interface |  |
| `VrmAvatarPrefAdapter` | interface |  |

## src/kernel/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `allStatDefs` | function | Return all registered stat definitions sorted ascending by id. |
| `ComponentRef` | interface |  |
| `ComponentWriter` | interface | A writer token: only the module that claimed the component can write or structurally change it. |
| `Controller` | interface |  |
| `CONTROLLER_STREAM_ID` | const |  |
| `createQueuedController` | function |  |
| `createSimulation` | function |  |
| `defineComponent` | function | Components are static, module-level constants. |
| `defineGridLayer` | function |  |
| `defineModifier` | function | Registers an entity-level modifier component ({ value: 'i32' }) under a stat and op. |
| `defineStat` | function | Register a stat definition; idempotent on identical normalized spec, throws on conflict. |
| `evaluateStat` | function | Evaluate a stat through the 4-stage pipeline: add -> curve(rateBp) -> BigInt mult_bp -> clamp/quantize. |
| `Faction` | component def | Kernel contract components (ADR 0019/0021). |
| `getStatDef` | function | Look up a registered stat definition by id. |
| `GridLayerWriter` | interface |  |
| `InWorld` | component def |  |
| `ModifierDomainWriter` | interface | A domain writer token: only the module that claimed the modifier domain can replace or clear its faction modifier entries. |
| `OPERATIONAL_EXCLUDE` | const |  |
| `QueuedController` | interface | A controller whose commands are pushed from outside (e.g. local input routed through the runtime). |
| `ReadonlyNumberArray` | type |  |
| `restoreSimulation` | function |  |
| `runScenario` | function |  |
| `SimBuilder` | interface |  |
| `SimConfig` | interface |  |
| `SimModule` | interface |  |
| `Simulation` | interface |  |
| `SpawnInit` | type |  |
| `SubjectTags` | component def | Interned capability/prototype tag set id (0 = none, 1..65535 = interned sorted unique tags). |
| `SystemContext` | interface | The context a system / effect / command handler / snapshot builder sees. |
| `UnderConstruction` | component def | Set by construction while a structure is being built (claimed there). |
| `UnlockDomainWriter` | interface | A domain writer token: only the module that claimed the unlock domain can update its faction unlock ids. |
| `VisibilityQuery` | type | Per-observer visibility predicate injected into snapshot channel builders (M5 fog): vision wires its layer query in app/; filtered features declare it optional and default to all-visible. |
| `WriteView` | type |  |

## src/meta/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `abandonCampaign` | function |  |
| `ActiveCampaignV1` | interface |  |
| `AvailableSectorsResult` | interface |  |
| `buildSaveSummary` | function |  |
| `chooseDirective` | function |  |
| `composeMatchSetup` | function |  |
| `createDefaultProfile` | function |  |
| `CREDITS_CURRENCY_KEY` | const |  |
| `DefaultProfileOptions` | interface |  |
| `DirectiveOfferV1` | interface |  |
| `drawDirectiveChoices` | function |  |
| `equipDoctrine` | function |  |
| `evaluateContractKpis` | function |  |
| `isDoctrineUnlocked` | function |  |
| `KpiEvaluationResult` | interface |  |
| `MailInstanceV1` | interface |  |
| `markMailRead` | function |  |
| `MAX_MAIL_INBOX` | const |  |
| `MAX_SECTOR_HISTORY` | const |  |
| `PermanentProfileV1` | interface |  |
| `PlayerProfileV1` | interface |  |
| `PRACTICE_CURRENCY_KEY` | const |  |
| `ProfileSaveSummary` | interface |  |
| `ProfileStatsV1` | interface |  |
| `RESEARCH_CURRENCY_KEY` | const |  |
| `resolveAvailableSectors` | function |  |
| `resolveBorderBonusesForSector` | function |  |
| `ResolvedDoctrineGroup` | interface |  |
| `resolveDefaultProject` | function |  |
| `ResolvedFoundryNode` | interface |  |
| `resolveDoctrineGroups` | function |  |
| `resolveFoundryNodes` | function |  |
| `sanitizeProfile` | function |  |
| `SanitizeProfileResult` | interface |  |
| `ScenarioRecord` | interface |  |
| `SectorOutcomeV1` | interface |  |
| `settleMatch` | function |  |
| `SettleMatchContext` | interface |  |
| `SettleMatchResult` | interface |  |
| `startCampaign` | function |  |
| `StartCampaignParams` | interface |  |
| `unlockAcademyDoctrine` | function |  |
| `unlockFoundryNode` | function |  |
| `validateEquippedDoctrines` | function |  |

## src/modes/assault/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `AssaultChannel` | channel def | Snapshot channel carrying the assault match outcome and eliminated factions. |
| `assaultEnded` | function | Predicate checking whether the assault match has ended in `snapshot`. |
| `assaultModules` | function | Create the assault mode sim modules (victory checks, match probes, and summary). |
| `AssaultState` | interface | Per-observer assault match state payload. |
| `defaultSetup` | function |  |
| `MatchSummaryChannel` | channel def |  |

## src/modes/assault/protocol.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `AssaultChannel` | channel def | Snapshot channel carrying the assault match outcome and eliminated factions. |
| `AssaultEliminated` | event def | Event emitted when a participant faction loses its last operational core. |
| `AssaultEnded` | event def | Event emitted once when the assault match ends; winner is the surviving faction id, -1 for a draw. |
| `AssaultState` | interface | Per-observer assault match state payload. |
| `DirectorBreather` | stat def | Breather delay in ticks between assault waves (hyperbolic diminishing returns, floor-quantized, min 20, max 72_000). |
| `DirectorWaveCap` | stat def | Maximum monster count per assault wave squad (linear response, floor-quantized, min 1, max 64). |

## src/modes/assault/ui/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `assaultAudioContributions` | const | Assault mode client audio contributions for match outcomes and core eliminations. |

## src/protocol/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `FactionMatchSummary` | interface |  |
| `MainToWorker` | type |  |
| `MatchOutcome` | type |  |
| `MatchSetup` | type |  |
| `MatchSummary` | interface |  |
| `MatchSummaryChannel` | channel def |  |
| `parseMatchSetup` | function |  |
| `RuntimeStats` | interface |  |
| `SPEED_STEPS` | const | ADR 0005: index 0 is paused; indices are multipliers of base speed. |
| `WorkerToMain` | type |  |

## src/render/scene.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `PreparedSceneLayer` | interface |  |
| `prepareSceneLayers` | function |  |
| `SCENE_ORDER` | const | Named order segments (ADR 0062 §4). |
| `SceneContext` | interface | Shared read-only dependencies every scene layer may need. |
| `SceneLayerDef` | type | A layer may bind static match data before it mounts. |
| `SceneLayerProps` | interface |  |
| `waitForSceneFrame` | function | Yield scene preparation until the next display frame or cancellation. |

## src/render/theme/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `applyStageToneMapping` | function |  |
| `evalAnalyticalHeightFog` | const | Closed-form analytical exponential height fog optical attenuation (in-scatter fraction in [0, 1]) along the camera-to-world ray. |
| `evalPhysicalSkyRadiance` | const | Pure-code physical Rayleigh + Ozone (Chappuis band) + dual-lobe Mie atmospheric sky radiance in linear HDR space, calibrated for Battle's Zero-Toe Khronos PBR Neutral display transform. |
| `HUB_SPACE_BG_HEX` | const |  |
| `isSoftwareRenderer` | function | Accepts StageRenderer, WebGLRenderingContext, WebGL2RenderingContext, or WebGPUAdapterSummary. |
| `PostEffects` | function |  |
| `RenderVisual` | interface |  |
| `SceneLighting` | function |  |
| `ThemeBackground` | function |  |
| `VISUAL` | const | Calibrated for Battle Zero-Toe PBR Neutral + environmentIntensity 0.56. |

## src/testing/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `denseUnits` | function | Read the dense-units snapshot channel for one faction (the common `dense(sim)` helper previously copy-pasted per test world). |
| `makeGrid` | function | Grid builder from ASCII rows: '.' (anything else) = flat ground, '#' = rock surface 1, '^' or 'r' = ramp, 'p' = plateau (height 1), '1'..'9' = height level. |
| `must` | function | Require a base-pack entry by name: throws with the entry name when the registry lookup misses (a content bug, not a test expectation). |

## src/ui/hub/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `EndSettlementSummary` | interface |  |
| `HubDirectiveOfferView` | interface |  |
| `HubDoctrineGroupView` | interface |  |
| `HubFoundryNodeView` | interface |  |
| `HubIncompatibleSaveWarning` | interface |  |
| `HubOverlay` | function |  |
| `HubPackView` | interface |  |
| `HubProjectOptionView` | interface |  |
| `HubProjectView` | interface |  |
| `HubReadOnlyReason` | type |  |
| `HubSectorView` | interface |  |
| `MailInstanceView` | interface |  |
| `TitleOverlay` | function |  |

## src/ui/hud-panels.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `groupHudPanels` | function | Sort all defs (stable, duplicate-id throw), then group by slot. |
| `HudContext` | interface | Shared read-only dependencies every HUD panel may need. |
| `HudPanelDef` | interface |  |
| `HudPanelGroups` | type |  |
| `HudPanelProps` | interface |  |
| `HudSlot` | type |  |

## src/ui/inspector/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `createInspectorPanel` | function |  |
| `defineInspectorSubject` | function |  |
| `hpValueText` | function |  |
| `indexInspectorSubjects` | function |  |
| `indexOfHandle` | function | Shared row-lookup helper for inspector resolvers (ADR 0062 step 3). |
| `InspectorActions` | function |  |
| `inspectorStyles` | const |  |
| `InspectorSubjectDef` | interface |  |
| `InspectorViewContext` | interface |  |
| `matchInspection` | function | The shell matches the fetched inspection to the active subject's handle once; resolvers receive null for any other handle. |
| `ModifiersSection` | function |  |
| `SubjectKind` | type |  |

## src/ui/kit/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `ActionButton` | function |  |
| `cx` | function |  |
| `Kbd` | function |  |
| `MeterBar` | function |  |
| `RateBadge` | function |  |
| `SegmentedTabs` | function |  |
| `TacticalPanel` | function |  |
| `ToastItem` | interface |  |
| `ToastStack` | function |  |

## src/ui/loading/index.ts

| 名称 | 种类 | 说明 |
|---|---|---|
| `DeploymentWait` | function | Only shown if the deployment is still waiting after its normal deadline. |
| `LoadingOverlay` | function |  |

## src/ui/minimap/index.tsx

| 名称 | 种类 | 说明 |
|---|---|---|
| `createMinimapPanel` | function |  |
| `MinimapMark` | type |  |
| `MinimapMarkDef` | interface |  |
| `MinimapRasterDef` | interface | Per-cell raster passes over the cached terrain image, applied in order on every recomposite. |
| `resolveDisposition` | function | Shared faction→disposition resolver for mark collectors. |
