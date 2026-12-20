import { privateKeyToAccount } from "viem/accounts";
import { POLICY_VERSION } from "../../../../lib/concordium-settle-engine";
import { listPaymentAdapters } from "../../../../lib/payment-adapters/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getPublicEvmAgentAddress(): `0x${string}` | null {
  try {
    const raw = process.env.EVM_AGENT_PRIVATE_KEY?.trim();
    if (!raw || !/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) {
      return null;
    }
    const pk = (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
    return privateKeyToAccount(pk).address;
  } catch {
    return null;
  }
}

export async function GET() {
  const evmAgentAddress = getPublicEvmAgentAddress();
  const rails = listPaymentAdapters().map((adapter) => {
    if (adapter.id === "evm-erc20-base-sepolia") {
      return {
        ...adapter.capabilities,
        configured: evmAgentAddress !== null,
        agentAddress: evmAgentAddress,
        agentExplorerUrl: evmAgentAddress
          ? `https://sepolia.basescan.org/address/${evmAgentAddress}`
          : null,
      };
    }
    return adapter.capabilities;
  });

  return Response.json(
    {
      ok: true,
      policyVersion: POLICY_VERSION,
      count: rails.length,
      rails,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
