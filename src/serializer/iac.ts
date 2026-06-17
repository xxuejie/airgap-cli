import { AccountShareResponse, IACMessageDefinitionObjectV3, IACMessageType, Serializer, SerializerV3, generateId } from '@airgap/serializer'
import { ProtocolSymbols } from '@airgap/coinlib-core'
import { Result } from '@airgap/serializer/v3/interfaces'

export interface SyncAccountData {
  protocol: ProtocolSymbols
  publicKey: string
  derivationPath: string
  isExtendedPublicKey: boolean
  masterFingerprint: string
  groupId: string
  groupLabel: string
  isActive: boolean
}

export interface IacMessage {
  id: string | number
  protocol: ProtocolSymbols
  type: IACMessageType
  payload: any
}

export async function buildAccountShareMessage(data: SyncAccountData): Promise<IACMessageDefinitionObjectV3> {
  const payload: AccountShareResponse = {
    publicKey: data.publicKey,
    derivationPath: data.derivationPath,
    isExtendedPublicKey: data.isExtendedPublicKey,
    masterFingerprint: data.masterFingerprint,
    isActive: data.isActive,
    groupId: data.groupId,
    groupLabel: data.groupLabel
  }

  return {
    id: generateId(8),
    protocol: data.protocol,
    type: IACMessageType.AccountShareResponse,
    payload
  }
}

export async function serializeMessages(messages: IACMessageDefinitionObjectV3[]): Promise<string> {
  return SerializerV3.getInstance().serialize(messages)
}

export async function deserializeData(data: string): Promise<IacMessage[]> {
  // Try v3 first
  try {
    const result = await SerializerV3.getInstance().deserialize(data)
    const messages = result.deserialize
      .filter((item: Result<IACMessageDefinitionObjectV3, Error>): item is { ok: true; value: IACMessageDefinitionObjectV3 } => item.ok)
      .map((item: { ok: true; value: IACMessageDefinitionObjectV3 }) => item.value as IacMessage)
    if (messages.length > 0) {
      return messages
    }
  } catch {
    // ignore, try v2
  }

  // Fall back to v2 (returns array of strings)
  const v2 = Serializer.getInstance()
  const deserialized = await v2.deserialize([data])
  return deserialized.map((msg) => msg as unknown as IacMessage)
}

export async function serializeTransactionRequest(message: IacMessage): Promise<string[]> {
  return Serializer.getInstance().serialize([message as any])
}

export async function serializeTransactionResponse(message: IacMessage): Promise<string[]> {
  return Serializer.getInstance().serialize([message as any])
}
