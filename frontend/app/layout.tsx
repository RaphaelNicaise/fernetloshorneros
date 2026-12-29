import type React from "react"
import type { Metadata } from "next"
import { Cinzel_Decorative, Montserrat } from "next/font/google"
import "./globals.css"
import { Providers } from "@/app/providers"
import { Toaster } from "@/components/ui/toaster"
import { DESCORCHE_SCRIPT } from "@/components/home/descorche-script"

const cinzelDecorative = Cinzel_Decorative({
  weight: ["400", "700", "900"],
  subsets: ["latin"],
  variable: "--font-cinzel",
})
const montserrat = Montserrat({ subsets: ["latin"], variable: "--font-montserrat" })

const SITE_URL = "https://fernetloshorneros.com"
const OG_IMAGE = `${SITE_URL}/fernet1.webp`

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: {
    canonical: SITE_URL,
  },
  title: {
    default: "Los Horneros Fernet — Artesanal Argentino",
    template: "%s | Los Horneros Fernet",
  },
  description:
    "Fernet artesanal de la Región Pampeana, elaborado con más de 20 hierbas seleccionadas, en lotes limitados y numerados. Botella de 750 ml.",
  keywords: [
    "fernet artesanal",
    "fernet argentino",
    "los horneros fernet",
    "fernet premium",
    "fernet edición limitada",
    "fernet artesanal argentina",
    "fernet lote limitado",
  ],
  authors: [{ name: "Los Horneros Fernet" }],
  icons: {
    icon: "/logonuevo.png",
    shortcut: "/logonuevo.png",
    apple: "/logonuevo.png",
  },
  openGraph: {
    title: "Los Horneros Fernet — Artesanal Argentino",
    description:
      "Fernet artesanal de la Región Pampeana, elaborado con más de 20 hierbas seleccionadas, en lotes limitados y numerados.",
    url: SITE_URL,
    siteName: "Los Horneros Fernet",
    locale: "es_AR",
    type: "website",
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "Fernet Los Horneros — Artesanal Argentino" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Los Horneros Fernet — Artesanal Argentino",
    description: "Fernet artesanal de la Región Pampeana, en lotes limitados y numerados.",
    images: [OG_IMAGE],
  },
  robots: { index: true, follow: true },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
      className={`${cinzelDecorative.variable} ${montserrat.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: DESCORCHE_SCRIPT }} />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&icon_names=add_shopping_cart"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "Organization",
              name: "Los Horneros Fernet",
              url: SITE_URL,
              logo: `${SITE_URL}/logo-fernet.png`,
              sameAs: [
                "https://www.instagram.com/fernetloshorneros",
                "https://www.tiktok.com/@santiredruelloo",
              ],
              description:
                "Fernet artesanal argentino elaborado con más de 20 hierbas seleccionadas. Producción en lotes limitados y numerados.",
            }),
          }}
        />
      </head>
      <body suppressHydrationWarning className="font-sans antialiased">
        <Providers>
          {children}
          <Toaster />
        </Providers>
        
        {/* Umami Analytics (proxied via Nginx) */}
        <script
          defer
          src="https://umami.fernetloshorneros.com/script.js"
          data-website-id="a0377baa-7149-482e-b4a5-3d19cfb08a15" 
        ></script>
      </body>
    </html>
  )
}
