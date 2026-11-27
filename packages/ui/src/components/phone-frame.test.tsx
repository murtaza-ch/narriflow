import { expect, test } from "bun:test"
import { ChakraProvider } from "@chakra-ui/react"
import { renderToStaticMarkup } from "react-dom/server"
import { system } from "../theme"
import { PhoneFrame } from "./phone-frame"

test("the phone frame is drawn with fills, never a border", () => {
  const html = renderToStaticMarkup(
    <ChakraProvider value={system}>
      <PhoneFrame width="300px">
        <span>screen</span>
      </PhoneFrame>
    </ChakraProvider>,
  )
  // The component's own rules, without the global reset.
  const own = [...html.matchAll(/<style data-emotion="css [^"]*">([^<]*)<\/style>/g)].map((match) => match[1]).join("")
  expect(html).toContain("screen")
  expect(own).toContain("background:var(--chakra-colors-studio-raised)")
  expect(own).not.toMatch(/border(?!-radius)(-[a-z]+)*\s*:/)
})
