"use client"

import type React from "react"
import { CartProvider } from "@/lib/cart-context"
import { WaitlistModalProvider } from "@/lib/waitlist-modal-context"
import { ContactModalProvider } from "@/lib/contact-modal-context"
import { WaitlistModal } from "@/components/waitlist-modal"
import { ContactModal } from "@/components/contact-modal"
import { MotionConfig } from "framer-motion"
import { AgeGateProvider } from "@/components/age-gate"

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <CartProvider>
        <WaitlistModalProvider>
          <ContactModalProvider>
            <AgeGateProvider>{children}</AgeGateProvider>
            <WaitlistModal />
            <ContactModal />
          </ContactModalProvider>
        </WaitlistModalProvider>
      </CartProvider>
    </MotionConfig>
  )
}
