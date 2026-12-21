// ─────────────────────────────────────────────────────────────────────────────
// REVIEWS — real Google reviews, copied from the Manhattan Mint
// Google Business Profile.
//
// To add a new one: copy the reviewer's name, star rating, text, and month
// from the profile and add an entry with source: "Google".
//
// The overall rating and review count are NOT hardcoded here — the homepage
// pulls them live from Google Places (src/lib/google-rating.ts) and hides the
// number when the fetch fails. GOOGLE_REVIEWS_URL (the official profile share
// link) lives in src/lib/google-reviews.ts and is re-exported for convenience.
// ─────────────────────────────────────────────────────────────────────────────

import { GOOGLE_REVIEWS_URL } from "@/lib/google-reviews";
export { GOOGLE_REVIEWS_URL };

export const YELP_REVIEWS_URL = "https://www.yelp.com/biz/manhattan-mint-nyc-new-york";

// Header line for each source block on the home page. Copied from the
// profiles (2026-12-21: Google 5.0 / 27, Yelp 5.0 / 3); the Google count is
// replaced by the live Places number when that fetch is configured. Bump the
// Yelp count whenever a new Yelp review is added below.
export const REVIEW_SOURCES = {
	Google: { rating: 5.0, count: 27, url: GOOGLE_REVIEWS_URL },
	Yelp: { rating: 5.0, count: 3, url: YELP_REVIEWS_URL },
} as const;

export type Review = {
	author: string;
	neighborhood?: string;
	rating: 1 | 2 | 3 | 4 | 5;
	text: string;
	date: string; // e.g. "June 2026" — shown under the review
	source: "Google" | "Yelp" | "Direct";
};

export const reviews: Review[] = [
	{
		author: "Oliver Bott",
		rating: 5,
		text: "First time using Manhattan Mint and I'm already booking again. Erika came on time, was super friendly, and my apartment hasn't looked this good since I moved in. She got the spots I always skip, like the baseboards and behind the toilet, and the kitchen was spotless. Booking was easy and they kept me updated the whole time. If you're in Manhattan and want a cleaner you can trust, ask for Erika.",
		date: "December 2026",
		source: "Google",
	},
	{
		author: "Jody Cohn",
		rating: 5,
		text: "I had 2 different cleaners from Manhattan Mint during the few months my regular housekeeper was away. They were both extremely hard working, thorough, honest, and efficient. My apartment was very clean after their visits and I would hire them again in the future if I needed to. It was a pleasure dealing with this company. Easy to book cleanings and fair pricing. I paid a bit more for the first “deep” cleaning and then a lower price for each regular cleaning thereafter. Highly recommend!",
		date: "October 2026",
		source: "Google",
	},
	{
		author: "Nate Joseph",
		rating: 5,
		text: "I cannot praise the results of Manhattan Mint's great deep cleaning job enough! I've hired cleaners before, but this is the first time I can absolutely say that I was absolutely floored by the quality and attention to detail this service provided. Veronica did a phenomenal job cleaning our apartment and I will be having Manhattan Mint clean my apartment every time from now on. I cannot recommend them enough!",
		date: "September 2026",
		source: "Google",
	},
	{
		author: "Pierce O'Malley",
		rating: 5,
		text: "Great experience from start to finish. The team was professional, on time, and did an excellent job. My apartment looked spotless, and they paid attention to all the little details. Definitely one of the better cleaning services I've used in Manhattan.",
		date: "December 2026",
		source: "Google",
	},
	{
		author: "Alex Yuan",
		rating: 5,
		text: "With roommates in the West Village, the apartment can get pretty messy. These guys did a great job getting everything back in shape. Super easy to work with. Definitely booking biweekly going forward",
		date: "December 2026",
		source: "Google",
	},
	{
		author: "Olivia Dailey",
		rating: 5,
		text: "Highly recommend! Booking was super easy and the showed up in time. They did a very thorough clean. I will definitely be booking them again!!",
		date: "December 2026",
		source: "Google",
	},
	{
		author: "Cameron Aynehchi",
		rating: 5,
		text: "They have been cleaning my place for a while now and I'm always happy when I get home after. Always on time, easy to deal with, and actually pays attention to the small stuff, like the baseboards and behind the toilet, which most people skip. My apartment's not huge but it gets messy fast, and she never makes it feel like a big deal. Fair price too. Would definitely recommend. She even cleaned my air filters, now that's detail... let's go!",
		date: "November 2026",
		source: "Google",
	},
	{
		author: "Lucas McNamara",
		rating: 5,
		text: "Manhattan Mint completely exceeded my expectations. I've used a few cleaning services in the city and this was by far the most thorough and professional. Every corner was spotless, they were on time, and the communication leading up to the appointment was seamless. My apartment hasn't felt this fresh in months. Highly recommend if you want a premium, reliable clean without the hassle",
		date: "July 2026",
		source: "Google",
	},
	{
		author: "Ethan Kaplan",
		rating: 5,
		text: "Found my new cleaning service. They came on time and did a great job. Definitely recommend if you live in the city.",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Omran Bazerbashi",
		rating: 5,
		text: "On time clean. Cleaner was super friendly. Will be using again",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Kemper Edwards",
		rating: 5,
		text: "Top-notch management, keen attention to detail, and prompt and personal customer service",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Cameron Kharazi",
		rating: 5,
		text: "I live in LES where things get dirty fast… they do a deep clean quickly and efficiently to always get me right",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Kelly Nichirco",
		rating: 5,
		text: "Excellent! Easy to communicate with and efficient",
		date: "November 2026",
		source: "Google",
	},
	{
		author: "Josef Szende",
		rating: 5,
		text: "Cleaned exactly as we asked for! Spotless!",
		date: "August 2026",
		source: "Google",
	},
	{
		author: "Lauren Elia",
		rating: 5,
		text: "The best in the business. Excellent work cannot recommend more",
		date: "July 2026",
		source: "Google",
	},
	{
		author: "Alexia Martin",
		rating: 5,
		text: "Exceptional service, always friendly professional and do a great job. Highly recommend.",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Brianna Heaney",
		rating: 5,
		text: "Amazing experience! Very thorough, professional, and always timely. 10/10 recommend",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Hailey S",
		rating: 5,
		text: "quick and easy booking, employees are professional and trustworthy!",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Ricky Dodge",
		rating: 5,
		text: "Quality doesn't cost, it pays. Worth every penny!",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Xhesika Doci",
		rating: 5,
		text: "great service and great results. highly recommend!",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Caroline Welsh",
		rating: 5,
		text: "Always great! Very timely and professional!",
		date: "July 2026",
		source: "Google",
	},
	{
		author: "Florence Amelia",
		rating: 5,
		text: "Great service, would definitely recommend",
		date: "July 2026",
		source: "Google",
	},
	{
		author: "Lindsay Bergman",
		rating: 5,
		text: "Fantastic service and attitude",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Connor Byrne",
		rating: 5,
		text: "Quick and efficient",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Zachary Petrolia",
		rating: 5,
		text: "Highly recommend",
		date: "June 2026",
		source: "Google",
	},
	{
		author: "Nick C.",
		rating: 5,
		text: "I had a great experience with Manhattan Mint. I've tried a few cleaning services for my apartment and Manhattan Mint tops the list in quality of service. It felt like I was stepping into a new apartment. Very reasonable pricing and haven't been able to find better value elsewhere.",
		date: "September 2026",
		source: "Yelp",
	},
	{
		author: "Erin S.",
		rating: 5,
		text: "My apartment was spotless and it felt so good to end the week with a clean place. I will definitely be using them again!",
		date: "September 2026",
		source: "Yelp",
	},
	// As of 2026-12-21 every Google review that has text is listed above (25).
	// The other two on the profile (s b, Julian Medina) are star ratings only.
];
