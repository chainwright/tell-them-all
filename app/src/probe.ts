// Platform probe pages, only reachable with ?probe=<name> (used by scripts/probes.ts).
import { CreateStartUpPageContainer, TextContainerProperty, type EvenAppBridge } from '@evenrealities/even_hub_sdk'

export async function runProbe(bridge: EvenAppBridge, name: string): Promise<boolean> {
  if (name !== 'textcolor') return false
  // Five rows, one per textColor level 0..4, each in its own container at a known y.
  const rows = [0, 1, 2, 3, 4].map(
    (level) =>
      new TextContainerProperty({
        xPosition: 0, yPosition: level * 56, width: 576, height: 56,
        borderWidth: 0, borderColor: 0, paddingLength: 6,
        containerID: level + 1, containerName: `lvl${level}`,
        content: `textColor ${level}: Hi Anna / Привіт, Олена`,
        textColor: level, isEventCapture: level === 4 ? 1 : 0,
      }),
  )
  const r = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({ containerTotalNum: 5, textObject: rows }))
  console.log(`[tta] probe textcolor created=${r}`)
  return true
}
