export type AccessPointField =
  | "all"
  | "title"
  | "author"
  | "subject"
  | "isbn"
  | "call_number"
  | "publisher"
  | "series"
  | "branch";

export type SortOption =
  | "relevance"
  | "title_match"
  | "year_desc"
  | "popular"
  | "available";

export type SearchStrategy = "hybrid" | "semantic" | "bm25f";

export interface SearchFilters {
  field?: AccessPointField;
  branch?: string;
  collection?: string;
  author?: string;
  subject?: string;
  publisher?: string;
  availableOnly?: boolean;
  yearFrom?: number;
  yearTo?: number;
  itemtype?: string;
  sortBy?: SortOption;
}

export interface BookRecord {
  biblionumber: number;
  title: string;
  subtitle: string;
  author: string;
  additional_authors: string;
  all_authors: string;
  isbn: string;
  publishercode: string;
  publication_place: string;
  publicationyear: number;
  editionstatement: string;
  pages: string;
  seriestitle: string;
  series_volume: string;
  language: string;
  itemtype: string;
  ddc_classification: string;
  cn_class: string;
  subjects: string;
  abstract: string;
  bibliography_note: string;
  electronic_url: string;
  holdings_count: number;
  available_holdings_count: number;
  total_checkouts: number;
  home_branches: string;
  shelving_locations: string;
  collection_codes: string;
  call_numbers: string;
  barcodes: string;
  cover_url: string;
  cover_fetched: number;
}

export type VectorSource =
  | "gemini-direct"
  | "cached-query"
  | "python-term-vectors-768d"
  | "python-rocchio-768d"
  | "turso-term-vectors-768d"
  | "semantic-centroid-prf"
  | "none";

export interface ScoreBreakdown {
  bm25f: number;
  bm25fRaw: number;
  vector: number;
  vectorSource: VectorSource;
  graph: number;
  exact: number;
  availabilityBoost: number;
  rrfScore: number;
  finalScore: number;
  similarityPercent: number;
  titleMatchPercent: number;
  matchedFields: string[];
  parametersSummary: string;
}

export interface ScoredBook extends BookRecord {
  scores: ScoreBreakdown;
  matchReasons: string[];
  userRatingAvg?: number;
  userRatingCount?: number;
}

export type QueryIntent = "count_aggregate" | "access_point" | "semantic_rag";

export interface QueryPlan {
  intent: QueryIntent;
  author: string | null;
  publisher: string | null;
  didYouMean: string | null;
  enhancedQuery: string | null;
  enhancementReason: string | null;
  topicKeywords: string[];
  subjectPhrases: string[];
  classPrefixes: string[];
  preferTextbooks: boolean;
  semanticQuery: string;
  bm25Terms: string[];
}

export interface FacetBucket {
  value: string;
  count: number;
}

export interface ResultFacets {
  totalResults: number;
  availableCount: number;
  authors: FacetBucket[];
  branches: FacetBucket[];
  collections: FacetBucket[];
  subjects: FacetBucket[];
  publishers: FacetBucket[];
  years: FacetBucket[];
}

export interface PublisherBreakdownItem {
  publisher: string;
  count: number;
}

export interface AggregationResult {
  authorQuery: string | null;
  publisherQuery: string | null;
  totalBooks: number;
  totalCopies: number;
  availableCopies: number;
  matchedAuthors: string[];
  matchedPublishers: string[];
  publisherBreakdown: PublisherBreakdownItem[];
  source: "neo4j+turso" | "turso" | "neo4j";
  cypherQuery: string;
  sqlQuery: string;
  books: BookRecord[];
}

export interface BookNeighborhood {
  book: BookRecord;
  authors: { name: string; role: string }[];
  publisher: string | null;
  subjects: string[];
  classifications: string[];
  series: string | null;
  branches: string[];
  collections: string[];
  relatedBooks: {
    biblionumber: number;
    title: string;
    author: string;
    publicationyear: number;
    call_numbers: string;
    available_holdings_count: number;
    cover_url?: string;
    sharedReasons: string[];
  }[];
}

export interface SearchResponseMetadata {
  strategy: SearchStrategy;
  vectorSource: VectorSource;
  weights: {
    bm25f: number;
    vector: number;
    graph: number;
    exact: number;
    rrfK: number;
  };
}

export interface ChatResponse {
  query: string;
  didYouMean: string | null;
  enhancedQuery: string | null;
  enhancementReason: string | null;
  answer: string | null;
  intent: QueryIntent;
  plan: QueryPlan;
  books: ScoredBook[];
  facets: ResultFacets;
  aggregation: AggregationResult | null;
  searchMeta: SearchResponseMetadata | null;
  timingsMs: {
    plan: number;
    retrieval: number;
    synthesis: number;
    total: number;
  };
}
