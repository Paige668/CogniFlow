class DocumentError(Exception):
    """The document itself cannot be used, so trying again will not help.

    The message is shown to the user who uploaded it: no internal details in it.
    """
