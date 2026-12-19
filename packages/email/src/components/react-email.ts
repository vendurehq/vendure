import type { ComponentPropsWithoutRef, ForwardRefExoticComponent, RefAttributes } from 'react';
import {
    Body as UpstreamBody,
    Button as UpstreamButton,
    Column as UpstreamColumn,
    Container as UpstreamContainer,
    Head as UpstreamHead,
    Heading as UpstreamHeading,
    Hr as UpstreamHr,
    Html as UpstreamHtml,
    Img as UpstreamImg,
    Link as UpstreamLink,
    Preview as UpstreamPreview,
    Row as UpstreamRow,
    Section as UpstreamSection,
    Text as UpstreamText,
} from 'react-email';

/*
 * The React Email components that the package uses. The build replaces the compiled form of this
 * module with a bundle of these components (see `bundle-react-email.mjs`), so that the published
 * package does not depend on `react-email`: that package also contains the preview server and the
 * CLI of React Email, and installs their dependencies. Import the components from this module only.
 *
 * The exports are constants, not re-exports, so that the published types name only React types.
 */

type HeadingProps = Readonly<
    ComponentPropsWithoutRef<'h1'> & { as?: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' }
>;

export const Body = UpstreamBody;
export const Button = UpstreamButton;
export const Column = UpstreamColumn;
export const Container = UpstreamContainer;
export const Head = UpstreamHead;
// The type of the upstream component uses a type that the package does not export, so it gets a
// type here. It leaves out the margin props (`m`, `mx`, `mt` and so on).
export const Heading: ForwardRefExoticComponent<HeadingProps & RefAttributes<HTMLHeadingElement>> =
    UpstreamHeading;
export const Hr = UpstreamHr;
export const Html = UpstreamHtml;
export const Img = UpstreamImg;
export const Link = UpstreamLink;
export const Preview = UpstreamPreview;
export const Row = UpstreamRow;
export const Section = UpstreamSection;
export const Text = UpstreamText;
