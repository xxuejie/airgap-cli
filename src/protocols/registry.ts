import { MainProtocolSymbols, ProtocolSymbols } from '@airgap/coinlib-core'
import { BitcoinModule } from '@airgap/bitcoin'
import { EthereumModule } from '@airgap/ethereum'
import {
  AirGapModule,
  AirGapOfflineProtocol,
  AirGapV3SerializerCompanion,
  V3SchemaConfiguration
} from '@airgap/module-kit'
import { SchemaRoot, SerializerV3 } from '@airgap/serializer'

// Import v0 side effects to register v2 serializer schemas.
require('@airgap/ethereum/v0')
require('@airgap/bitcoin/v0')

export interface ProtocolEntry {
  symbol: ProtocolSymbols
  module: AirGapModule<any>
  createOfflineProtocol: () => Promise<AirGapOfflineProtocol>
  createSerializerCompanion: () => Promise<AirGapV3SerializerCompanion>
}

export class ProtocolRegistry {
  private readonly modules: Map<ProtocolSymbols, ProtocolEntry> = new Map()

  public async init(): Promise<void> {
    await this.registerEthereum()
    await this.registerBitcoin()
  }

  private async registerEthereum(): Promise<void> {
    const module = new EthereumModule()
    const offlineProtocol = (await module.createOfflineProtocol(MainProtocolSymbols.ETH)) as AirGapOfflineProtocol
    const serializerCompanion = await module.createV3SerializerCompanion()

    this.registerSchema(serializerCompanion)

    this.modules.set(MainProtocolSymbols.ETH, {
      symbol: MainProtocolSymbols.ETH,
      module,
      createOfflineProtocol: async () => offlineProtocol,
      createSerializerCompanion: async () => serializerCompanion
    })
  }

  private async registerBitcoin(): Promise<void> {
    const module = new BitcoinModule()
    const protocols: Array<MainProtocolSymbols.BTC | MainProtocolSymbols.BTC_SEGWIT | MainProtocolSymbols.BTC_TAPROOT> = [
      MainProtocolSymbols.BTC,
      MainProtocolSymbols.BTC_SEGWIT,
      MainProtocolSymbols.BTC_TAPROOT
    ]
    const serializerCompanion = await module.createV3SerializerCompanion()

    this.registerSchema(serializerCompanion)

    for (const symbol of protocols) {
      const offlineProtocol = (await module.createOfflineProtocol(symbol)) as AirGapOfflineProtocol
      this.modules.set(symbol, {
        symbol,
        module,
        createOfflineProtocol: async () => offlineProtocol,
        createSerializerCompanion: async () => serializerCompanion
      })
    }
  }

  private registerSchema(companion: AirGapV3SerializerCompanion): void {
    for (const schemaConfig of companion.schemas) {
      const patchedSchema = patchSchemaRoot(schemaConfig.schema)
      SerializerV3.addSchema(schemaConfig.type, patchedSchema, schemaConfig.protocolIdentifier as ProtocolSymbols)
    }
  }

  public get(symbol: ProtocolSymbols): ProtocolEntry | undefined {
    return this.modules.get(symbol)
  }

  public list(): ProtocolSymbols[] {
    return Array.from(this.modules.keys())
  }
}

function patchSchemaRoot(schemaInfo: { schema: SchemaRoot }): { schema: SchemaRoot } {
  const schema = schemaInfo.schema
  if (schema.$ref) {
    return schemaInfo
  }

  const definitions = schema.definitions
  if (!definitions) {
    return schemaInfo
  }

  // Some generated v1 schemas are missing the root $ref. Find the main object
  // definition (the one that is an object and contains publicKey/transaction).
  const candidates = Object.entries(definitions).filter(([_, value]) => {
    const item = value as any
    return item.type === 'object' && item.properties && item.properties.publicKey && item.properties.transaction
  })

  if (candidates.length >= 1) {
    return {
      schema: {
        ...schema,
        $ref: `#/definitions/${candidates[0][0]}`
      }
    }
  }

  return schemaInfo
}
