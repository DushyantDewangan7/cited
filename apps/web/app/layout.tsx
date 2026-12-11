import type { Metadata } from 'next';
import { Instrument_Sans, Source_Serif_4 } from 'next/font/google';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import './globals.css';

const instrument = Instrument_Sans({ variable: '--font-instrument', subsets: ['latin'] });
const sourceSerif = Source_Serif_4({ variable: '--font-source-serif', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Cited',
  description: 'Ask questions about your documents. Every answer shows where it came from.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Browser extensions add attributes to <html> before hydration; ignore that one element.
    <html
      lang="en"
      suppressHydrationWarning
      className={`${instrument.variable} ${sourceSerif.variable} h-full antialiased`}
    >
      <body className="min-h-full">
        <TooltipProvider>{children}</TooltipProvider>
        <Toaster position="bottom-left" />
      </body>
    </html>
  );
}
