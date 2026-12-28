options(shiny.autoreload = TRUE)
library(shiny)
library(ggplot2)

parse_vcf <- function(path) {
  lines <- readLines(path, warn = FALSE)
  body <- lines[!startsWith(lines, "##")]
  hdr <- strsplit(sub("^#", "", body[1]), "\t")[[1]]
  rows <- do.call(rbind, strsplit(body[-1], "\t"))
  df <- as.data.frame(rows, stringsAsFactors = FALSE)
  names(df) <- hdr
  get_info <- function(info, key) {
    m <- regmatches(info, regexpr(paste0("(?<=^|;)", key, "=[^;]+"), info, perl = TRUE))
    ifelse(length(m) == 0, NA_character_, sub(paste0("^", key, "="), "", m))
  }
  gt_of <- function(col) sub(":.*", "", col)
  df$pos <- as.numeric(df$POS)
  df$qual <- as.numeric(df$QUAL)
  df$gene <- vapply(df$INFO, get_info, character(1), key = "GENE")
  df$impact <- vapply(df$INFO, get_info, character(1), key = "IMPACT")
  df$csq <- vapply(df$INFO, get_info, character(1), key = "CSQ")
  df$af <- as.numeric(vapply(df$INFO, get_info, character(1), key = "AF"))
  df$acmg <- vapply(df$INFO, get_info, character(1), key = "ACMG")
  df$proband_gt <- gt_of(df$PROBAND)
  df$mother_gt <- gt_of(df$MOTHER)
  df$father_gt <- gt_of(df$FATHER)
  df$inheritance <- ifelse(
    df$proband_gt != "0/0" & df$mother_gt == "0/0" & df$father_gt == "0/0", "DE_NOVO",
    ifelse(df$proband_gt == "1/1" & df$mother_gt == "0/1" & df$father_gt == "0/1", "AR_HOM",
    ifelse(df$mother_gt != "0/0" & df$father_gt == "0/0", "MAT_INH", "PAT_INH"))
  )
  df
}

vcf_path <- if (file.exists("../../data/trio_case_01.vcf")) "../../data/trio_case_01.vcf" else "data/trio_case_01.vcf"
variants_df <- parse_vcf(vcf_path)

ui <- fluidPage(
  tags$head(tags$style(HTML("
    body { background: #0f1117; color: #f3f4f6; padding: 14px; font-family: system-ui, sans-serif; }
    .well { background: #161922; border-color: #262b36; }
    table.table { color: #e5e7eb; font-size: 12px; }
    .table-striped>tbody>tr:nth-of-type(odd) { background-color: #141821; }
  "))),
  titlePanel("Pi BioRoam · Trio Variant Explorer (Trio Case 01)"),
  tags$p(style = "color: #9ca3af; margin-top: -8px; margin-bottom: 14px;", textOutput("deNovoSubtitle", inline = TRUE)),
  sidebarLayout(
    sidebarPanel(
      width = 3,
      sliderInput("max_af", "Max gnomAD AF:", min = 0.0001, max = 0.2, value = 0.05, step = 0.001),
      checkboxGroupInput("impacts", "Impact:", choices = c("HIGH", "MODERATE", "LOW"), selected = c("HIGH", "MODERATE")),
      checkboxGroupInput("modes", "Trio Segregation:", choices = c("DE_NOVO", "MAT_INH", "PAT_INH", "AR_HOM"), selected = c("DE_NOVO", "MAT_INH", "PAT_INH", "AR_HOM"))
    ),
    mainPanel(
      width = 9,
      plotOutput("trioPlot", height = "250px"),
      tableOutput("trioTable")
    )
  )
)

server <- function(input, output) {
  filtered <- reactive({
    subset(variants_df, af <= input$max_af & impact %in% input$impacts & inheritance %in% input$modes)
  })
  output$deNovoSubtitle <- renderText({
    d <- filtered()
    n_dn <- sum(d$inheritance == "DE_NOVO", na.rm = TRUE)
    sprintf("Filtered view: %d DE_NOVO variant%s (%d total shown)", n_dn, if (n_dn == 1L) "" else "s", nrow(d))
  })
  output$trioPlot <- renderPlot({
    d <- filtered()
    validate(need(nrow(d) > 0, "No variants match the active filter."))
    n_dn <- sum(d$inheritance == "DE_NOVO", na.rm = TRUE)
    ggplot(d, aes(x = -log10(af), y = qual, color = impact, shape = inheritance, label = gene)) +
      geom_point(aes(size = ifelse(inheritance == "DE_NOVO", 6, 4)), alpha = 0.9) +
      scale_size_identity() +
      geom_text(data = subset(d, inheritance != "DE_NOVO"), vjust = -1.1, size = 3.5, show.legend = FALSE) +
      geom_text(data = subset(d, inheritance == "DE_NOVO"), color = "#00ffff", fontface = "bold", vjust = -1.2, size = 4, show.legend = FALSE) +
      scale_color_manual(values = c(HIGH = "#ef4444", MODERATE = "#f59e0b", LOW = "#38bdf8")) +
      labs(
        title = "Trio Variant Prioritization (Rarity vs Quality)",
        subtitle = sprintf("%d DE_NOVO variant%s in filtered view", n_dn, if (n_dn == 1L) "" else "s"),
        x = "-log10(gnomAD AF)",
        y = "QUAL"
      ) +
      theme_minimal(base_size = 12) +
      theme(
        plot.background = element_rect(fill = "#0f1117", color = NA),
        panel.background = element_rect(fill = "#141821", color = NA),
        panel.grid.major = element_line(color = "#262b36"),
        panel.grid.minor = element_blank(),
        text = element_text(color = "#e5e7eb"),
        axis.text = element_text(color = "#cbd5e1")
      )
  }, bg = "#0f1117")
  output$trioTable <- renderTable({
    d <- filtered()
    d[, c("CHROM", "POS", "gene", "impact", "acmg", "inheritance", "proband_gt", "mother_gt", "father_gt", "af")]
  })
}

shinyApp(ui, server)
