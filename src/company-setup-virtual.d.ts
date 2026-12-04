declare module 'virtual:larder-branding' {
  const brand: {
    name: string
    primaryColor: string
    todayHeading?: string
    stockIntro?: string
    categoryLabel?: string
    quoteFooter?: string
  }
  export default brand
}

declare module 'virtual:larder-first-run' {
  const firstRun: ReturnType<typeof import('./company-setup').projectCompanySetup>
  export default firstRun
}
