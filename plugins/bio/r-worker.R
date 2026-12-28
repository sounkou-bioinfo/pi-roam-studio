# Persistent R 4.6.2 JSON-lines worker for sounkou-bioinfo.workbench
# Uses evaluate + ragg + jsonlite (all installed in system R 4.6.2)

local({
  suppressPackageStartupMessages({
    library(evaluate)
    library(ragg)
    library(jsonlite)
  })

  work_env <- new.env(parent = globalenv())
  plot_dir <- tempfile("pi_r_plots_")
  dir.create(plot_dir, recursive = TRUE, showWarnings = FALSE)

  b64_encode <- function(raw_vec) {
    if (length(raw_vec) == 0L) return("")
    jsonlite::base64_enc(raw_vec)
  }

  inspect_env <- function(env = work_env) {
    nms <- ls(envir = env, all.names = FALSE)
    if (length(nms) == 0L) return(list())
    lapply(nms, function(nm) {
      obj <- tryCatch(get(nm, envir = env), error = function(e) NULL)
      cls <- paste(class(obj), collapse = ", ")
      dm <- dim(obj)
      shape <- if (!is.null(dm)) paste(dm, collapse = " x ") else paste0("len ", length(obj))
      sz <- tryCatch(format(utils::object.size(obj), units = "auto"), error = function(e) "")
      prev <- tryCatch({
        if (is.data.frame(obj)) {
          paste(colnames(obj)[seq_len(min(6L, ncol(obj)))], collapse = ", ")
        } else if (is.atomic(obj) && length(obj) <= 6L) {
          paste(as.character(obj), collapse = ", ")
        } else if (is.atomic(obj)) {
          paste0(paste(as.character(obj[seq_len(4L)]), collapse = ", "), ", ...")
        } else if (is.function(obj)) {
          paste0("function(", paste(names(formals(obj)), collapse = ", "), ")")
        } else {
          paste(utils::capture.output(utils::str(obj, max.level = 1L, give.attr = FALSE))[1L], collapse = "")
        }
      }, error = function(e) "")
      list(name = nm, class = cls, shape = shape, size = sz, preview = substr(prev, 1L, 140L))
    })
  }

  run_cell <- function(code) {
    unlink(list.files(plot_dir, full.names = TRUE))
    stdout_lines <- character()
    err_lines <- character()
    images <- list()

    plot_file <- file.path(plot_dir, "plot_%03d.png")
    ragg::agg_png(filename = plot_file, width = 800, height = 520, res = 120, background = "white")
    dev_id <- grDevices::dev.cur()
    try(grDevices::dev.control("enable"), silent = TRUE)
    on.exit({
      if (dev_id %in% grDevices::dev.list()) {
        try(grDevices::dev.off(dev_id), silent = TRUE)
      }
    }, add = TRUE)

    res <- tryCatch(
      evaluate::evaluate(
        input = code,
        envir = work_env,
        stop_on_error = 1L,
        keep_warning = TRUE,
        keep_message = TRUE,
        new_device = FALSE
      ),
      error = function(e) {
        err_lines <<- c(err_lines, conditionMessage(e))
        list()
      }
    )

    rp <- tryCatch(grDevices::recordPlot(), error = function(e) NULL)
    has_plot <- !is.null(rp) && length(rp[[1L]]) > 0L

    if (dev_id %in% grDevices::dev.list()) {
      try(grDevices::dev.off(dev_id), silent = TRUE)
    }

    for (item in res) {
      if (is.character(item)) {
        stdout_lines <- c(stdout_lines, sub("\n$", "", item))
      } else if (inherits(item, "message")) {
        stdout_lines <- c(stdout_lines, sub("\n$", "", conditionMessage(item)))
      } else if (inherits(item, "warning")) {
        stdout_lines <- c(stdout_lines, paste0("Warning: ", sub("\n$", "", conditionMessage(item))))
      } else if (inherits(item, "error")) {
        err_lines <- c(err_lines, paste0("Error: ", sub("\n$", "", conditionMessage(item))))
      } else if (inherits(item, "recordedplot")) {
        has_plot <- TRUE
      }
    }

    if (has_plot) {
      pngs <- sort(list.files(plot_dir, pattern = "\\.png$", full.names = TRUE))
      for (p in pngs) {
        sz <- file.info(p)$size
        if (!is.na(sz) && sz > 0) {
          raw_bytes <- readBin(p, what = "raw", n = sz)
          images[[length(images) + 1L]] <- list(mimeType = "image/png", data = b64_encode(raw_bytes))
        }
      }
    }

    list(
      ok = length(err_lines) == 0L,
      output = paste(stdout_lines, collapse = "\n"),
      error = paste(err_lines, collapse = "\n"),
      images = images,
      env = inspect_env(work_env)
    )
  }

  con <- file("stdin", open = "r")
  while (TRUE) {
    line <- readLines(con, n = 1L, warn = FALSE)
    if (length(line) == 0L) break
    line <- trimws(line)
    if (!nzchar(line)) next
    req <- tryCatch(jsonlite::fromJSON(line, simplifyVector = FALSE), error = function(e) NULL)
    if (is.null(req)) {
      cat(jsonlite::toJSON(list(id = "", ok = FALSE, error = "Invalid JSON request"), auto_unbox = TRUE), "\n", sep = "")
      flush(stdout())
      next
    }
    rid <- if (!is.null(req$id)) as.character(req$id) else ""
    op <- if (!is.null(req$op)) as.character(req$op) else "eval"
    resp <- tryCatch({
      if (op == "env") {
        list(id = rid, ok = TRUE, env = inspect_env(work_env))
      } else if (op == "reset") {
        rm(list = ls(envir = work_env, all.names = TRUE), envir = work_env)
        list(id = rid, ok = TRUE, env = list())
      } else {
        out <- run_cell(if (!is.null(req$code)) as.character(req$code) else "")
        c(list(id = rid), out)
      }
    }, error = function(e) {
      list(id = rid, ok = FALSE, output = "", error = conditionMessage(e), images = list(), env = inspect_env(work_env))
    })
    cat(jsonlite::toJSON(resp, auto_unbox = TRUE), "\n", sep = "")
    flush(stdout())
  }
})
